import { z } from 'zod';
import { describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerExecutionTools as registerExecutionToolsUnderTest, EXECUTION_MEMBER_TOOL_NAMES, getExecutionToolDescriptors, type RegisterExecutionToolOptions } from '../execution-mcp-tool.js';
import { createExecutionHandoffStore } from '../handoff-store.js';

/** Registers the tools with a Squad that may launch directly, unless the test sets the policy itself. */
function registerExecutionTools(server: Parameters<typeof registerExecutionToolsUnderTest>[0], options: RegisterExecutionToolOptions): void {
  registerExecutionToolsUnderTest(server, 'resolveLaunchApproval' in options ? options : { resolveLaunchApproval: () => 'direct', ...options });
}

type ToolHandler = (args: Record<string, unknown>) => Promise<{
  isError?: boolean;
  content: Array<{ type: string; text?: string }>;
}>;

function fakeServer() {
  const tools = new Map<string, ToolHandler>();
  const definitions = new Map<string, unknown>();
  return {
    definitions,
    server: { registerTool: (name: string, definition: unknown, handler: ToolHandler) => { tools.set(name, handler); definitions.set(name, definition); } },
    tools
  };
}

function text(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content[0]?.text ?? '';
}

function service() {
  const respond = vi.fn(async (..._args: unknown[]) => ({ ok: true as const, value: { id: 'execution-1', state: 'RUNNING' } }));
  const executionRecord = {
    id: 'execution-1',
    jobTitle: 'Ship',
    state: 'RUNNING',
    deliveries: [{
      id: 'delivery-1',
      state: 'LEASED',
      payload: { text: 'secret response' },
      recipientPrincipalId: 'worker-principal',
      recipientAuthorizationId: 'worker-authorization',
      leaseId: 'secret-lease',
      lastError: 'private delivery error'
    }]
  };
  return {
    start: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1', state: 'RUNNING', resumeToken: 'resume-token', resumeTokenExpiresAt: 1735689600000 } })),
    resumeBinding: vi.fn(async () => ({ ok: true as const, value: { callerPrincipalId: 'session-1', effectiveOwnerPrincipalIds: ['session-2'] } })),
    status: vi.fn(async () => executionRecord),
    list: vi.fn(async () => [executionRecord]),
    snapshot: vi.fn(async () => ({ execution: executionRecord, executions: [executionRecord], events: [], nextAfter: 0, truncated: false, artifacts: [{ id: 'artifact-1', name: 'result.md', mediaType: 'text/markdown', content: 'secret' }], artifactsTruncated: false })),
    events: vi.fn(async () => [{ sequence: 1, summary: 'Execution reserved' }]),
    reportEvent: vi.fn(async () => ({ ok: true as const, value: { outcome: 'accepted', event: { sequence: 2 } } })),
    stop: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1', state: 'STOPPED' } })),
    respond,
    respondToSlotAsOwner: vi.fn(async (...args: unknown[]) => {
      const delivered = await (respond as unknown as (...a: unknown[]) => Promise<{ ok: boolean }>)(...args);
      return delivered.ok ? { ...delivered, sessionLive: true } : delivered;
    }),
    blockerSlotLive: vi.fn(async () => undefined),
    restartSlotAsOwner: vi.fn(async () => ({ ok: true as const, value: { slotId: 's', sessionId: 'n', mode: 'restarted' as const, sessionLive: true as const } })),
    releaseUnitAsOwner: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1', stateVersion: 9 } })),
    resume: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1', state: 'RUNNING' } }))
    ,controlWithHandoff: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1', state: 'RUNNING' } }))
    ,retry: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1', attempt: 2, state: 'RUNNING' } }))
    ,resumeRun: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1', attempt: 2, state: 'RUNNING' } }))
    ,recoverRetained: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1', attempt: 2, state: 'RUNNING' } }))
    ,putArtifact: vi.fn(async () => ({ ok: true as const, value: { id: 'artifact-1' } })),
    listArtifacts: vi.fn(async () => [{ id: 'artifact-1', content: 'secret' }]),
    mintResumeGrant: vi.fn(async () => ({ ok: true as const, value: { token: 'replacement-token', expiresAt: 100 } }))
    ,registerPlan: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1' } }))
    ,claimWork: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1' } }))
    ,assignWork: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1' } }))
    ,completeWork: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1' } }))
    ,failWork: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1' } }))
    ,blockWork: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1' } }))
    ,releaseWork: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1' } }))
    ,reportBoundEvent: vi.fn(async () => ({ ok: true as const, value: { outcome: 'accepted' } }))
    ,putBoundArtifact: vi.fn(async () => ({ ok: true as const, value: { id: 'artifact-1' } }))
    ,listBoundArtifacts: vi.fn(async () => ({ ok: true as const, value: [{ id: 'artifact-1' }] }))
    ,listSources: vi.fn(async () => ({ ok: true as const, value: { sources: [{ id: 'source-1' }] } }))
    ,readSource: vi.fn(async () => ({ ok: true as const, value: { content: 'chunk' } }))
    ,completeByCoordinatorBinding: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1', state: 'COMPLETED' } }))
    ,completeByCoordinator: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1', state: 'COMPLETED' } }))
    ,retryWork: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1' } }))
    ,revokeResumeGrant: vi.fn(async () => ({ ok: true as const, value: { revoked: 1 } }))
    ,pullDelivery: vi.fn(async () => ({ ok: true as const, value: null }))
    ,ackDelivery: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1', state: 'RUNNING' } }))
    ,snapshotBound: vi.fn(async () => ({ execution: executionRecord, executions: [executionRecord], events: [], nextAfter: 0, truncated: false, artifacts: [], artifactsTruncated: false }))
    ,dispatchReady: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1' } }))
    ,answerBlockerByCoordinator: vi.fn(async () => ({ ok: true as const, pending: true as const, notified: true, value: { id: 'execution-1' } }))
  };
}

async function tools_failure(tools: Map<string, ToolHandler>, name: string, extra: Record<string, unknown>) {
  const result = await tools.get(name)!({ executionId: 'execution-1', expectedStateVersion: 4, ...extra });
  expect(result.isError).toBe(true);
  expect(text(result)).toBe(`${name} failed: stale execution state`);
}

const contractFixturePath = fileURLToPath(new URL('../../../../test/fixtures/execution-contract-v1.json', import.meta.url));

describe('execution MCP tools', () => {
  it('accepts and forwards shared launch options inline and from request files', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 's', projectId: 'p', service: execution as never, validateRouteIdentity: () => true });
    const input = { version: 1, teamId: 't', launchRequestId: 'l', slots: [{ initialTask: 'work' }], worktree: false, onComplete: 'leave', push: true, checks: ['verify'], failurePolicyDefault: 'fail-run' };
    const descriptor = getExecutionToolDescriptors().find(tool => tool.name === 'execution.start')!;
    expect(descriptor.schema.safeParse(input).success).toBe(true);
    expect(descriptor.schema.safeParse({ ...input, push: 'yes' }).success).toBe(false);
    await tools.get('execution.start')!(input);
    expect(execution.start).toHaveBeenLastCalledWith('s', 'p', expect.objectContaining({ onComplete: 'leave', push: true, checks: ['verify'], failurePolicyDefault: 'fail-run' }), undefined);
    const dir = await mkdtemp(join(tmpdir(), 'execution-start-options-'));
    const previous = process.env.ZCC_DATA_DIR;
    process.env.ZCC_DATA_DIR = dir;
    try {
      await mkdir(join(dir, 'execution-requests'));
      const file = join(dir, 'execution-requests', 'request.json');
      await writeFile(file, JSON.stringify(input));
      expect(await tools.get('execution.start')!({ requestPath: file })).not.toMatchObject({ isError: true });
      expect(execution.start).toHaveBeenCalledTimes(2);
      expect(execution.start).toHaveBeenLastCalledWith('s', 'p', expect.objectContaining({ onComplete: 'leave', push: true, checks: ['verify'], failurePolicyDefault: 'fail-run' }), undefined);
    } finally {
      if (previous === undefined) delete process.env.ZCC_DATA_DIR; else process.env.ZCC_DATA_DIR = previous;
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('lists authorized project check names and never projects frozen commands', async () => {
    const execution = { ...service(), listNamedChecks: vi.fn(async () => ['verify']) };
    execution.status.mockResolvedValueOnce({ id: 'execution-1', state: 'RUNNING', resolvedChecks: [{ name: 'verify', reference: 'check:verify', command: 'secret-command' }] } as never);
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 's', projectId: 'p', service: execution as never, validateRouteIdentity: () => true });
    expect(text(await tools.get('execution.checks.list')!({}))).toBe('{"names":["verify"]}');
    expect(execution.listNamedChecks).toHaveBeenCalledWith('p');
    expect(text(await tools.get('execution.status')!({ executionId: 'execution-1' }))).not.toContain('secret-command');
  });
  it.each(['compact', 'full'])('keeps private retry data out of %s MCP status', async (mode) => {
    const execution = service();
    execution.status.mockResolvedValueOnce({ id: 'execution-1', state: 'RUNNING', workUnits: [{ id: 'a', retryFeedback: { kind: 'structured', body: 'nested-secret' }, failureRetry: { retries: 1, iterations: 1, identicalFailures: 0, fingerprint: 'fingerprint-secret' } }] } as never);
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 's', projectId: 'p', service: execution as never, validateRouteIdentity: () => true });
    const result = await tools.get('execution.status')!({ executionId: 'execution-1', mode });
    expect(result.isError).toBeFalsy();
    if (mode === 'full') {
      expect(JSON.parse(text(result)).workUnits[0].failureRetry).toEqual({ retries: 1, iterations: 1, identicalFailures: 0 });
    }
    expect(text(result)).not.toContain('nested-secret');
    expect(text(result)).not.toContain('fingerprint-secret');
  });
  it('accepts retry limits matching parser and store boundaries in registered work units', () => {
    const execution = service();
    const { server, definitions } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 's', projectId: 'p', service: execution as never, validateRouteIdentity: () => true });
    const definition = definitions.get('execution.plan.register') as { inputSchema: Record<string, z.ZodType> };
    const work = { id: 'a', title: 'A', task: 'Work', dependencies: [], onFailure: { kind: 'retry', stepId: 'a', maxRetries: 100, maxIterations: 150, noProgressLimit: 101 }, checks: ['verify'] };
    expect(z.object(definition.inputSchema).safeParse({ executionId: 'e', workUnits: [work] }).success).toBe(true);
    expect(z.object(definition.inputSchema).safeParse({ executionId: 'e', workUnits: [{ ...work, onFailure: { ...work.onFailure, maxRetries: 101 } }] }).success).toBe(false);
  });
  it('awaits async false authorization across every execution and handoff verb', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, {
      sessionId: 'thread-1', projectId: 'project-1', service: execution as never,
      validateRouteIdentity: async () => false,
      handoffs: {} as never, validateHandoffTarget: async () => false, approveHandoff: async () => false
    });
    for (const [name, handler] of tools) {
      const result = await handler({});
      expect(result.isError, name).toBe(true);
      expect(text(result), name).toBe(`${name} unavailable: session MCP is not authorized for this live session.`);
    }
    for (const method of Object.values(execution)) expect(method).not.toHaveBeenCalled();
  });

  it('awaits separate async owner denial without widening member or legacy authority', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, {
      sessionId: 'thread-1', projectId: 'project-1', service: execution as never,
      validateRouteIdentity: async () => true, validateOwnerRouteIdentity: async () => false
    });
    for (const name of ['execution.start', 'execution.snapshot', 'execution.resume_binding']) {
      expect((await tools.get(name)!({ executionId: 'execution-1', token: 'token' })).isError).toBe(true);
    }
    expect(execution.start).not.toHaveBeenCalled();
    expect(execution.snapshot).not.toHaveBeenCalled();
    expect(execution.resumeBinding).not.toHaveBeenCalled();
  });

  it('awaits cohort binding and forwards only host identity', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    const bound = { executionId: 'execution-1', projectId: 'project-1', role: 'worker' as const, slotId: 'worker-1' };
    const resolveCohortBinding = vi.fn(async () => bound);
    registerExecutionTools(server as never, {
      sessionId: 'thread-1', projectId: 'project-1', service: execution as never,
      validateRouteIdentity: async () => true, resolveCohortBinding
    });
    expect((await tools.get('execution.work.claim')!({ executionId: 'execution-1', workUnitId: 'unit-1' })).isError).toBeFalsy();
    expect(resolveCohortBinding).toHaveBeenCalledWith('thread-1', 'project-1', undefined);
    expect(execution.claimWork).toHaveBeenCalledWith(bound, 'unit-1', undefined, 'thread-1');
  });

  it.each([
    { projectId: 'wrong-project' }, { executionId: 'wrong-execution' },
    { memberFence: { bindingId: 'wrong-binding', generation: 1 } },
    { memberFence: { bindingId: 'binding-1', generation: 2 } }, { memberFence: undefined }
  ])('rejects async mismatched member binding %j without owner fallback', async (override) => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, {
      sessionId: 'thread-1', projectId: 'project-1', service: execution as never,
      memberFence: { bindingId: 'binding-1', generation: 1 },
      validateRouteIdentity: async () => true, validateOwnerRouteIdentity: async () => true,
      resolveCohortBinding: async () => ({
        executionId: 'execution-1', projectId: 'project-1', role: 'worker', slotId: 'worker-1',
        memberFence: { bindingId: 'binding-1', generation: 1 }, ...override
      })
    });
    for (const name of ['execution.work.claim', 'execution.snapshot', 'execution.event', 'execution.complete']) {
      expect((await tools.get(name)!({ executionId: 'execution-1', workUnitId: 'unit-1' })).isError, name).toBe(true);
    }
    for (const method of Object.values(execution)) expect(method).not.toHaveBeenCalled();
    expect(tools.has('execution.start')).toBe(false);
    expect(tools.has('execution.resume_binding')).toBe(false);
    expect(tools.has('execution.stop')).toBe(false);
  });

  it.each(['worker', 'orchestrator'] as const)('checks %s allowlist before invoking service on fenced routes', async (role) => {
    const execution = service();
    const { server, tools } = fakeServer();
    const memberFence = { bindingId: 'binding-1', generation: 1 };
    registerExecutionTools(server as never, {
      sessionId: 'thread-1', projectId: 'project-1', service: execution as never, memberFence,
      validateRouteIdentity: async () => true,
      resolveCohortBinding: async () => ({ executionId: 'execution-1', projectId: 'project-1', role, slotId: 'slot-1', memberFence })
    });
    const other = role === 'worker' ? 'execution.plan.register' : 'execution.work.claim';
    expect((await tools.get(other)!({ executionId: 'execution-1', workUnits: [], workUnitId: 'unit-1' })).isError).toBe(true);
    expect(execution.registerPlan).not.toHaveBeenCalled();
    expect(execution.claimWork).not.toHaveBeenCalled();
    expect((await tools.get('execution.snapshot')!({ executionId: 'execution-1' })).isError).toBeFalsy();
    expect(execution.snapshotBound).toHaveBeenCalled();
    expect(execution.snapshot).not.toHaveBeenCalled();
    expect((await tools.get('execution.event')!({ executionId: 'execution-1', slotId: 'forged', producerRole: 'orchestrator' })).isError).toBe(true);
    expect(execution.reportBoundEvent).not.toHaveBeenCalled();
    expect([...tools.keys()].sort()).toEqual([...new Set(Object.values(EXECUTION_MEMBER_TOOL_NAMES).flat())].sort());
  });

  it('member catalogs omit artifact tools and ordinary unit results create no artifacts', async () => {
    const all = Object.values(EXECUTION_MEMBER_TOOL_NAMES).flat() as string[];
    expect(all.filter((name) => name.startsWith('execution.artifact.'))).toEqual([]);
    const execution = service();
    const memberFence = { bindingId: 'binding-1', generation: 1 };
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, {
      sessionId: 'worker', projectId: 'project-1', service: execution as never, memberFence,
      validateRouteIdentity: async () => true,
      resolveCohortBinding: async () => ({ executionId: 'execution-1', projectId: 'project-1', role: 'worker', slotId: 'slot-1', memberFence })
    });
    expect(tools.has('execution.artifact.put')).toBe(false);
    expect(tools.has('execution.artifact.list')).toBe(false);
    await tools.get('execution.work.complete')!({ executionId: 'execution-1', workUnitId: 'unit-1', result: 'done' });
    expect(execution.putArtifact).not.toHaveBeenCalled();
    expect(execution.putBoundArtifact).not.toHaveBeenCalled();
  });

  it('rejects whitespace-only completion without trimming code blocks or shortening the limit', async () => {
    const execution = service();
    Object.assign(execution, { workUnitDeclaresOutput: vi.fn(async () => false) });
    const { server, tools, definitions } = fakeServer();
    registerExecutionTools(server as never, {
      sessionId: 'worker', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true,
      resolveCohortBinding: () => ({ executionId: 'execution-1', projectId: 'project-1', role: 'worker', slotId: 'slot-1' })
    });
    const definition = definitions.get('execution.work.complete') as { inputSchema: Record<string, z.ZodType> };
    const schema = z.object(definition.inputSchema);
    const input = { executionId: 'execution-1', workUnitId: 'unit-1', result: '    npm test\n    npm build  ' };
    expect(schema.safeParse({ ...input, result: ' \n\t ' }).success).toBe(false);
    const complete = tools.get('execution.work.complete')!;
    await complete(schema.parse(input));
    expect(execution.completeWork).toHaveBeenCalledWith(expect.anything(), 'unit-1', input.result, undefined, true, undefined);
    const tooLong = await complete(schema.parse({ ...input, result: ' ' + 'x'.repeat(2048) }));
    expect(text(tooLong)).toContain('2049 chars');
    expect(execution.completeWork).toHaveBeenCalledTimes(1);
  });

  it('captures canonical strict schemas including requestPath without running service', () => {
    const descriptors = getExecutionToolDescriptors();
    expect(getExecutionToolDescriptors()).toBe(descriptors);
    const start = descriptors.find((descriptor) => descriptor.name === 'execution.start')!;
    expect(start.schema.safeParse({ requestPath: '/tmp/request.json' }).success).toBe(true);
    expect(start.schema.safeParse({ requestPath: '/tmp/request.json', projectId: 'forged' }).success).toBe(false);
    expect(start.inputSchema).toHaveProperty('anyOf');
  });

  it('rejects Modern member execution calls with stripped route fence even when owner gate accepts liveness', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, {
      sessionId: 'thread-1', projectId: 'project-1', service: execution as never,
      validateRouteIdentity: async () => true, validateOwnerRouteIdentity: async () => true,
      resolveCohortBinding: async () => ({
        executionId: 'execution-1', projectId: 'project-1', role: 'worker', slotId: 'worker-1',
        memberFence: { bindingId: 'binding-1', generation: 1 }
      })
    });
    for (const [name, handler] of tools) {
      expect((await handler({ executionId: 'execution-1' })).isError, name).toBe(true);
    }
    for (const method of Object.values(execution)) expect(method).not.toHaveBeenCalled();
  });

  it('registers only route-scoped execution controls', () => {
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: service() as never, validateRouteIdentity: () => true });
    expect([...tools.keys()]).toEqual(expect.arrayContaining(['execution.whoami', 'execution.plan.register', 'execution.work.claim', 'execution.work.assign', 'execution.work.complete', 'execution.work.fail', 'execution.work.block', 'execution.work.release', 'execution.source.list', 'execution.source.read', 'execution.event', 'execution.artifact.put', 'execution.artifact.list', 'execution.complete']));
  });

  it('reports host-bound live route identity without accepting caller identity', async () => {
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, {
      sessionId: 'session-1', projectId: 'project-1', projectName: 'Project One',
      service: service() as never, validateRouteIdentity: () => true
    });

    await expect(tools.get('execution.whoami')!({ projectId: 'forged-project' }))
      .resolves.not.toMatchObject({ isError: true });
    expect(JSON.parse(text(await tools.get('execution.whoami')!({})))).toEqual({
      projectId: 'project-1', projectName: 'Project One', sessionLive: true
    });
  });

  it('describes missing route authorization without implying another project', async () => {
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, {
      sessionId: 'stale-session', projectId: 'project-1', service: service() as never,
      validateRouteIdentity: () => false
    });

    const result = await tools.get('execution.start')!({
      version: 1, teamId: 'team-1', launchRequestId: 'request-1', slots: [{ initialTask: 'work' }]
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toBe('execution.start unavailable: session MCP is not authorized for this live session.');
  });

  it('reports to a Modern owner as a thread when it asks, and to nobody otherwise', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, {
      sessionId: 'thread-1', projectId: 'project-1', service: execution as never, reportKind: 'thread',
      validateRouteIdentity: () => false, validateOwnerRouteIdentity: async () => true
    });
    const request = { version: 1, teamId: 'team-1', launchRequestId: 'request-1', slots: [{ initialTask: 'work' }] };
    await tools.get('execution.start')!({ ...request, notify: true });
    expect(execution.start).toHaveBeenLastCalledWith('thread-1', 'project-1', expect.not.objectContaining({ notify: true }), { reportTo: { kind: 'thread', id: 'thread-1', role: 'owner' } });
    // Opt-in: without notify (or with false) the owner keeps polling, exactly as before.
    await tools.get('execution.start')!(request);
    expect(execution.start).toHaveBeenLastCalledWith('thread-1', 'project-1', expect.anything(), undefined);
    await tools.get('execution.start')!({ ...request, notify: false });
    expect(execution.start).toHaveBeenLastCalledWith('thread-1', 'project-1', expect.anything(), undefined);
  });

  describe('launch approval', () => {
    const request = { version: 1, teamId: 'team-1', launchRequestId: 'request-1', slots: [{ initialTask: 'work' }] };
    const register = (resolveLaunchApproval: unknown) => {
      const execution = service();
      const { server, tools } = fakeServer();
      registerExecutionTools(server as never, {
        sessionId: 'session-1', projectId: 'project-1', service: execution as never,
        validateRouteIdentity: () => true, validateOwnerRouteIdentity: async () => true,
        resolveLaunchApproval: resolveLaunchApproval as never
      });
      return { execution, start: tools.get('execution.start')! };
    };

    it('refuses a review Squad with LAUNCH_REVIEW_REQUIRED and starts nothing', async () => {
      const resolve = vi.fn(async () => 'review' as const);
      const { execution, start } = register(resolve);
      const result = await start(request);
      expect(result.isError).toBe(true);
      expect(text(result)).toBe("execution.start failed: LAUNCH_REVIEW_REQUIRED: This Squad requires review before launch. Use squad_launch with mode 'review' so the user can Launch it from the Inbox.");
      expect(resolve).toHaveBeenCalledWith('team-1', 'project-1');
      expect(execution.start).not.toHaveBeenCalled();
    });

    it('starts a direct Squad', async () => {
      const { execution, start } = register(() => 'direct');
      expect((await start(request)).isError).not.toBe(true);
      expect(execution.start).toHaveBeenCalledTimes(1);
    });

    it('fails closed when no policy lookup is wired', async () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { execution, start } = register(undefined);
      const result = await start(request);
      expect(result.isError).toBe(true);
      expect(text(result)).toContain('LAUNCH_APPROVAL_UNAVAILABLE');
      expect(execution.start).not.toHaveBeenCalled();
      spy.mockRestore();
    });

    it('fails closed when the policy cannot be read', async () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { execution, start } = register(async () => { throw new Error('disk'); });
      const result = await start(request);
      expect(result.isError).toBe(true);
      expect(text(result)).toContain('LAUNCH_APPROVAL_UNAVAILABLE');
      expect(execution.start).not.toHaveBeenCalled();
      spy.mockRestore();
    });
  });

  it('refuses a blocker answer over 16 KiB with its size, and leaves slot replies alone', async () => {
    const execution = { ...service(), respondToHumanBlockerAsOwner: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1', state: 'RUNNING', stateVersion: 8 } })) };
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, {
      sessionId: 'thread-1', projectId: 'project-1', service: execution as never,
      validateRouteIdentity: () => true, validateOwnerRouteIdentity: async () => true
    });
    const respond = tools.get('execution.respond')!;
    const tooBig = await respond({ executionId: 'execution-1', expectedStateVersion: 7, blockerId: 'b1', message: 'x'.repeat(16 * 1024 + 1) });
    expect(tooBig.isError).toBe(true);
    expect(text(tooBig)).toBe('execution.respond failed: answer is 16385 bytes; max 16384.');
    expect(execution.respondToHumanBlockerAsOwner).not.toHaveBeenCalled();
    expect((await respond({ executionId: 'execution-1', expectedStateVersion: 7, blockerId: 'b1', message: 'x'.repeat(16 * 1024) })).isError).toBeFalsy();
    await respond({ executionId: 'execution-1', expectedStateVersion: 7, slotId: 's', message: 'x'.repeat(20 * 1024) });
    expect(execution.respond).toHaveBeenCalledOnce();
  });

  it('lets the owner answer a human blocker with execution.respond, and gates slot replies on the owner route', async () => {
    const execution = { ...service(), respondToHumanBlockerAsOwner: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1', state: 'RUNNING', stateVersion: 8, deliveries: ['secret'] } })) };
    const { server, tools } = fakeServer();
    let ownerLive = true;
    registerExecutionTools(server as never, {
      sessionId: 'thread-1', projectId: 'project-1', service: execution as never,
      validateRouteIdentity: () => false, validateOwnerRouteIdentity: async () => ownerLive
    });
    const respond = tools.get('execution.respond')!;
    const answered = await respond({ executionId: 'execution-1', expectedStateVersion: 7, blockerId: 'b1', message: 'About Atlas', clientRequestId: 'c1' });
    expect(answered.isError).toBeFalsy();
    expect(JSON.parse(text(answered))).toEqual({ executionId: 'execution-1', blockerId: 'b1', stateVersion: 8, state: 'RUNNING' });
    expect(execution.respondToHumanBlockerAsOwner).toHaveBeenCalledWith('thread-1', 'project-1', 'execution-1', 7, 'b1', 'c1', 'About Atlas', undefined);
    await respond({ executionId: 'execution-1', expectedStateVersion: 7, blockerId: 'b1', message: 'again' });
    expect(execution.respondToHumanBlockerAsOwner).toHaveBeenLastCalledWith('thread-1', 'project-1', 'execution-1', 7, 'b1', expect.stringMatching(/^mcp:/), 'again', undefined);
    execution.respondToHumanBlockerAsOwner.mockResolvedValueOnce({ ok: false, code: 'NOT_FOUND', message: 'execution blocker not found' } as never);
    expect(text(await respond({ executionId: 'execution-1', expectedStateVersion: 7, blockerId: 'gone', message: 'x' }))).toBe('execution.respond failed: execution blocker not found');
    for (const bad of [{ slotId: 's', blockerId: 'b' }, {}]) {
      expect(text(await respond({ executionId: 'execution-1', expectedStateVersion: 7, message: 'x', ...bad }))).toBe('execution.respond failed: pass exactly one of slotId or blockerId');
    }
    ownerLive = false;
    expect(text(await respond({ executionId: 'execution-1', expectedStateVersion: 7, blockerId: 'b1', message: 'x' }))).toContain('session MCP is not authorized');
    // A slot reply is owner-facing too: it needs the owner route gate.
    expect(text(await respond({ executionId: 'execution-1', expectedStateVersion: 7, slotId: 's', message: 'x' }))).toContain('session MCP is not authorized');
    expect(execution.respond).not.toHaveBeenCalled();
  });

  it('lets an owner answer a blocker without an expectedStateVersion, but a slot reply still needs one', async () => {
    const execution = { ...service(), respondToHumanBlockerAsOwner: vi.fn(async () => ({ ok: true as const, value: { id: 'execution-1', state: 'RUNNING', stateVersion: 9 } })) };
    const { server, tools, definitions } = fakeServer();
    registerExecutionTools(server as never, {
      sessionId: 'thread-1', projectId: 'project-1', service: execution as never,
      validateRouteIdentity: () => true, validateOwnerRouteIdentity: async () => true
    });
    const respond = tools.get('execution.respond')!;
    expect((await respond({ executionId: 'execution-1', blockerId: 'b1', message: 'Atlas', clientRequestId: 'c1' })).isError).toBeFalsy();
    expect(execution.respondToHumanBlockerAsOwner).toHaveBeenCalledWith('thread-1', 'project-1', 'execution-1', undefined, 'b1', 'c1', 'Atlas', undefined);
    expect((await respond({ executionId: 'execution-1', blockerId: 'b1', message: 'Atlas', clientRequestId: 'c2', scopeSplit: 'keep' })).isError).toBeFalsy();
    expect(execution.respondToHumanBlockerAsOwner).toHaveBeenLastCalledWith('thread-1', 'project-1', 'execution-1', undefined, 'b1', 'c2', 'Atlas', 'keep');
    const noVersionSlot = await respond({ executionId: 'execution-1', slotId: 's', message: 'x' });
    expect(noVersionSlot.isError).toBe(true);
    expect(text(noVersionSlot)).toContain('expectedStateVersion is required with slotId');
    expect(execution.respond).not.toHaveBeenCalled();
    expect(z.object((definitions.get('execution.respond') as { inputSchema: Record<string, z.ZodTypeAny> }).inputSchema).safeParse({ executionId: 'execution-1', blockerId: 'b1', message: 'x' }).success).toBe(true);
  });

  it('accepts owner start when only the owner-session gate is live', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, {
      sessionId: 'thread-1', projectId: 'project-1', service: execution as never,
      validateRouteIdentity: () => false,
      validateOwnerRouteIdentity: async () => true
    });
    const started = await tools.get('execution.start')!({
      version: 1, teamId: 'team-1', launchRequestId: 'request-1', slots: [{ initialTask: 'work' }]
    });
    expect(started.isError).toBeFalsy();
    expect(execution.start).toHaveBeenCalledWith('thread-1', 'project-1', expect.objectContaining({ teamId: 'team-1' }), undefined);

    const plan = await tools.get('execution.plan.register')!({
      executionId: 'execution-1', workUnits: [{ id: 'unit-1', title: 'Unit', task: 'Do it', dependencies: [] }]
    });
    expect(plan.isError).toBe(true);
    expect(text(plan)).toContain('session MCP is not authorized for this live session');
    expect(execution.registerPlan).not.toHaveBeenCalled();
  });

  it('does not expose raw recovery credentials from routine execution.start', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, {
      sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true,
      resolveCohortBinding: () => ({ executionId: 'execution-1', projectId: 'project-1', role: 'orchestrator', slotId: 'orchestrator:lead' })
    });
    const result = await tools.get('execution.start')!({ version: 1, teamId: 'team-1', launchRequestId: 'request-1', slots: [{ initialTask: 'work' }] });
    expect(JSON.parse(text(result))).toEqual({ id: 'execution-1', state: 'RUNNING' });
  });

  it('accepts and forwards generic preplanned work units', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });
    const workUnits = [{ id: 'a', title: 'A', task: 'A', dependencies: [], files: ['a.txt'], verification: ['check a'], requires: { skills: ['review'], mcpServers: ['repo'] } }];
    await expect(tools.get('execution.start')!({
      version: 1, teamId: 'team-1', launchRequestId: 'request-1', slots: [{ initialTask: 'work' }], workUnits
    })).resolves.not.toMatchObject({ isError: true });
    expect(execution.start).toHaveBeenCalledWith('session-1', 'project-1', expect.objectContaining({ workUnits }), undefined);
  });

  it('rejects work-unit requirement names outside the portable contract bounds', () => {
    const { server, definitions } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: service() as never, validateRouteIdentity: () => true });
    const schema = (definitions.get('execution.plan.register') as { inputSchema: { workUnits: { element: { safeParse(value: unknown): { success: boolean } } } } }).inputSchema.workUnits.element;
    expect(schema.safeParse({ id: 'unit', title: 'Unit', task: 'Work', dependencies: [], requires: { skills: ['x'.repeat(257)] } }).success).toBe(false);
    expect(schema.safeParse({ id: 'unit', title: 'Unit', task: 'Work', dependencies: [], requires: { mcpServers: Array.from({ length: 51 }, (_, index) => `mcp-${index}`) } }).success).toBe(false);
  });

  it('accepts bounded versioned routing metadata without caller slot authority', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, {
      sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true,
      resolveCohortBinding: () => ({ executionId: 'execution-1', projectId: 'project-1', role: 'orchestrator', slotId: 'orchestrator:lead' })
    });
    await tools.get('execution.plan.register')!({
      executionId: 'execution-1',
      workUnits: [{ id: 'unit-1', title: 'Unit', task: 'Do it', dependencies: [], routing: {
        version: 1, requiredRole: 'reviewer', hardSlotId: 'slot-1', minimumLevel: 'high',
        requiredCapabilities: ['review'], requiredModalities: ['text'], estimatedContextBytes: 1024
      } }]
    });
    expect(execution.registerPlan).toHaveBeenCalledWith(expect.anything(), expect.arrayContaining([
      expect.objectContaining({ routing: expect.objectContaining({ hardSlotId: 'slot-1', requiredRole: 'reviewer' }) })
    ]));
  });

  it('declares work units strict so unknown plan keys are rejected', () => {
    const { server, definitions } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: service() as never, validateRouteIdentity: () => true });
    const schema = (definitions.get('execution.plan.register') as { inputSchema: { workUnits: { element: { safeParse(value: unknown): { success: boolean } } } } }).inputSchema.workUnits.element;
    expect(schema.safeParse({ id: 'unit', title: 'Unit', task: 'Work', dependencies: [], unknownPlanKey: true }).success).toBe(false);
  });

  it('rejects aggregate preplanned work larger than the bounded start budget', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });
    const textValue = 'x'.repeat(2048);
    const workUnits = Array.from({ length: 100 }, (_, index) => ({
      id: `unit-${index}`, title: textValue, task: textValue, dependencies: [],
      files: Array.from({ length: 100 }, (__, fileIndex) => `path-${index}-${fileIndex}-${textValue}`),
      verification: [textValue]
    }));
    const result = await tools.get('execution.start')!({
      version: 1, teamId: 'team-1', launchRequestId: 'request-1', slots: [{ initialTask: 'work' }], workUnits
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain('workUnits must not exceed');
    expect(execution.start).not.toHaveBeenCalled();
  });

  it('loads and removes a bounded request file under the user home directory', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });
    // An isolated data dir: the request root follows ZCC_DATA_DIR, so no real ~/.zcc or ~/.zcc-dev is touched.
    const dataDir = await mkdtemp(join(tmpdir(), 'zcc-execution-requests-'));
    vi.stubEnv('ZCC_DATA_DIR', dataDir);
    const directory = join(dataDir, 'execution-requests');
    await mkdir(directory, { recursive: true });
    const file = join(directory, `${randomUUID()}.json`);
    try {
    await writeFile(file, JSON.stringify({
      version: 1,
      teamId: 'team-1',
      launchRequestId: 'request-1',
      slots: [{ initialTask: 'work' }],
      workUnits: [{ id: 'preplanned', title: 'Preplanned', task: 'Use request file plan', dependencies: [], readOnly: true }]
    }));
    await expect(tools.get('execution.start')!({ requestPath: file })).resolves.not.toMatchObject({ isError: true });
    await expect(readFile(file, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(execution.start).toHaveBeenCalledWith('session-1', 'project-1', expect.objectContaining({
      teamId: 'team-1',
      workUnits: [{ id: 'preplanned', title: 'Preplanned', task: 'Use request file plan', dependencies: [], readOnly: true }]
    }), undefined);
    } finally {
      vi.unstubAllEnvs();
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it('rejects request files outside user home without reading them', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });
    const file = join(await mkdtemp(join(tmpdir(), 'zcc-execution-start-')), 'request.json');
    await writeFile(file, '{}');
    await expect(tools.get('execution.start')!({ requestPath: file })).resolves.toMatchObject({ isError: true });
    expect(execution.start).not.toHaveBeenCalled();
    await rm(file, { force: true });
  });

  it('converts a rejected service op into a sanitized MCP error without leaking the internal message', async () => {
    const execution = service();
    execution.status.mockRejectedValueOnce(new Error('sensitive stack: db credentials at /etc/secret'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });
    const result = await tools.get('execution.status')!({ executionId: 'execution-1' });
    expect(result).toMatchObject({ isError: true });
    expect(text(result)).toBe('execution.status failed: internal error.');
    expect(text(result)).not.toContain('sensitive');
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('execution.status'), expect.any(Error));
    errorSpy.mockRestore();
  });

  it('uses generic execution start wording and forwards generic launch metadata', async () => {
    const execution = service();
    const { server, tools, definitions } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });
    await tools.get('execution.start')!({
      version: 1, launchKind: 'team', launchDisplay: { label: 'Release execution' }, teamId: 'team-1', launchRequestId: 'request-1', slots: [{ initialTask: 'work' }]
    });
    expect(definitions.get('execution.start')).toMatchObject({ description: expect.not.stringMatching(/Squad|Team/) });
    expect(execution.start).toHaveBeenCalledWith('session-1', 'project-1', expect.objectContaining({ launchKind: 'team', launchDisplay: { label: 'Release execution' } }), undefined);
  });

  it('redacts either recovery credential independently and forwards optional start policy', async () => {
    const variants = [
      { id: 'execution-1', state: 'RUNNING', resumeToken: 'secret' },
      { id: 'execution-2', state: 'RUNNING', resumeTokenExpiresAt: 123 }
    ];
    for (const value of variants) {
      const execution = service();
      execution.start.mockResolvedValue({ ok: true, value } as never);
      const { server, tools } = fakeServer();
      registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });
      const result = await tools.get('execution.start')!({
        version: 1, teamId: 'team-1', launchRequestId: 'request-1', slots: [{ initialTask: 'work' }],
        workflow: { kind: 'dag' }, deadlineMs: 1_000, maxConcurrent: 2, maxLaunches: 3
      });
      expect(text(result)).not.toContain('secret');
      expect(text(result)).not.toContain('resumeToken');
      expect(execution.start).toHaveBeenCalledWith('session-1', 'project-1', expect.objectContaining({
        workflow: { kind: 'dag' }, policy: { deadlineMs: 1_000, maxConcurrent: 2, maxLaunches: 3 }
      }), undefined);
    }
  });

  it('forwards the modern member generation with the claim so the service can fence a stale member', async () => {
    const execution = service();
    const binding = { executionId: 'execution-1', projectId: 'project-1', slotId: 'slot-1', role: 'worker' as const, memberFence: { bindingId: 'thread-9', generation: 7 } };
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'thread-9', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true, memberFence: binding.memberFence, resolveCohortBinding: () => binding });
    await tools.get('execution.work.claim')!({ executionId: 'execution-1', workUnitId: 'unit-1' });
    expect(execution.claimWork).toHaveBeenCalledWith(binding, 'unit-1', undefined, 'thread-9', 7);
  });

  it('derives execution project slot and role from host cohort and ignores forged authority fields', async () => {
    const execution = service();
    const binding = { executionId: 'execution-1', projectId: 'project-1', slotId: 'slot-1', role: 'worker' as const };
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'worker-session', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true, resolveCohortBinding: () => binding });
    await tools.get('execution.work.claim')!({ executionId: 'execution-1', workUnitId: 'unit-1', slotId: 'forged-slot', role: 'orchestrator' });
    await tools.get('execution.event')!({ executionId: 'execution-1', eventId: 'event-1', slotId: 'forged-slot', producerRole: 'orchestrator', type: 'progress', severity: 'info', summary: 'working' });
    expect(execution.claimWork).toHaveBeenCalledWith(binding, 'unit-1', undefined, 'worker-session');
    expect(execution.reportBoundEvent).toHaveBeenCalledWith(binding, expect.not.objectContaining({ slotId: expect.anything(), producerRole: expect.anything() }));
  });

  it('delegates dedicated coordinator assignment through host binding and requires assignedSlotId', async () => {
    const execution = service();
    const binding = { executionId: 'execution-1', projectId: 'project-1', slotId: 'orchestrator:lead', role: 'orchestrator' as const };
    const { server, tools, definitions } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'coordinator', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true, resolveCohortBinding: () => binding });
    const inputSchema = (definitions.get('execution.work.assign') as { inputSchema: { assignedSlotId: { safeParse(value: unknown): { success: boolean } } } }).inputSchema;
    expect(inputSchema.assignedSlotId.safeParse(undefined).success).toBe(false);
    await tools.get('execution.work.assign')!({ executionId: 'execution-1', workUnitId: 'unit-1', assignedSlotId: 'worker-1' });
    expect(execution.assignWork).toHaveBeenCalledWith(binding, 'unit-1', 'worker-1');
  });

  it('delegates engine-cascade dispatch through the coordinator host binding', async () => {
    const execution = service();
    const binding = { executionId: 'execution-1', projectId: 'project-1', slotId: 'orchestrator:lead', role: 'orchestrator' as const };
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'coordinator', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true, resolveCohortBinding: () => binding });
    const result = await tools.get('execution.work.dispatch_ready')!({ executionId: 'execution-1' });
    expect(result.isError).toBeFalsy();
    expect(execution.dispatchReady).toHaveBeenCalledWith(binding);
  });

  it('sanitizes structured and internal usage evidence from bound record responses', async () => {
    const execution = service();
    execution.completeWork.mockResolvedValueOnce({ ok: true, value: {
      id: 'execution-1', state: 'RUNNING', deliveries: [], usageObservations: [{ cumulative: { inputTokens: 9 } }], usageBaseline: { inputTokens: 5 },
      workUnits: [{ id: 'unit-1', state: 'COMPLETED', claimGeneration: 2, structuredResult: { raw: 'secret' } }]
    } } as never);
    const binding = { executionId: 'execution-1', projectId: 'project-1', slotId: 'slot-1', role: 'worker' as const };
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'worker', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true, resolveCohortBinding: () => binding });
    const payload = JSON.parse(text(await tools.get('execution.work.complete')!({ executionId: 'execution-1', workUnitId: 'unit-1', result: 'done' })));
    expect(payload).toMatchObject({ ok: true, workUnitId: 'unit-1', status: 'COMPLETED', claimGeneration: 2 });
    expect(payload).not.toHaveProperty('workUnits');
    expect(payload).not.toHaveProperty('usageObservations');
    expect(payload).not.toHaveProperty('usageBaseline');
  });

  it('registers execution.work.answer for the coordinator self-heal path', () => {
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'coordinator', projectId: 'project-1', service: service() as never, validateRouteIdentity: () => true });
    expect([...tools.keys()]).toContain('execution.work.answer');
  });

  it('requires a generation-fenced coordinator for a one-command review', async () => {
    const execution = { ...service(), reviewWorkerCommand: vi.fn(async () => ({ ok: true, value: true })) };
    const binding = { executionId: 'execution-1', projectId: 'project-1', slotId: 'orchestrator:lead', role: 'orchestrator' as const, memberFence: { bindingId: 'thread-9', generation: 7 } };
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'thread-9', projectId: 'project-1', service: execution as never,
      validateRouteIdentity: () => true, memberFence: binding.memberFence, resolveCohortBinding: () => binding });
    const args = { executionId: 'execution-1', slotId: 'slot-1', reviewId: 'a'.repeat(64), decision: 'deny' };
    await tools.get('execution.worker.review')!({ ...args, executionId: 'another' });
    expect(execution.reviewWorkerCommand).not.toHaveBeenCalled();
    await tools.get('execution.worker.review')!(args);
    expect(execution.reviewWorkerCommand).toHaveBeenCalledWith(binding, args.slotId, args.reviewId, 'deny');
  });

  it('requires an authenticated current CLI coordinator and rejects unfenced Threads', async () => {
    const execution = { ...service(), reviewWorkerCommand: vi.fn(async () => ({ ok: true, value: true })) };
    const binding = { executionId: 'execution-1', projectId: 'project-1', slotId: 'lead', role: 'orchestrator' as const, principalId: 'lead' };
    const args = { executionId: binding.executionId, slotId: 's', reviewId: 'a'.repeat(64), decision: 'allow_once' };
    for (const [authenticated, changes] of [[false, {}], [true, { principalId: 'other' }], [true, { role: 'worker' }],
      [true, { memberFence: { bindingId: 'lead', generation: 1 } }], [true, {}]] as const) {
      const { server, tools } = fakeServer();
      registerExecutionTools(server as never, { sessionId: 'lead', projectId: binding.projectId, service: execution as never,
        validateRouteIdentity: () => authenticated, resolveCohortBinding: () => ({ ...binding, ...changes }) });
      await tools.get('execution.worker.review')!(args);
    }
    expect(execution.reviewWorkerCommand).toHaveBeenCalledTimes(1);
    expect(execution.reviewWorkerCommand).toHaveBeenCalledWith(binding, 's', args.reviewId, 'allow_once');
  });

  it('passes a coordinator block audience through to the service', async () => {
    const execution = service();
    const binding = { executionId: 'execution-1', projectId: 'project-1', slotId: 'slot-1', role: 'worker' as const };
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'worker', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true, resolveCohortBinding: () => binding });
    await tools.get('execution.work.block')!({ executionId: 'execution-1', workUnitId: 'unit-1', blockerId: 'blocker-1', question: 'Which file?', audience: 'coordinator' });
    expect(execution.blockWork).toHaveBeenCalledWith(binding, 'unit-1', expect.objectContaining({ id: 'blocker-1', question: 'Which file?', audience: 'coordinator' }), undefined, true);
    await tools.get('execution.work.block')!({ executionId: 'execution-1', workUnitId: 'unit-1', blockerId: 'default', question: 'Which file?' });
    expect(execution.blockWork).toHaveBeenLastCalledWith(binding, 'unit-1', expect.objectContaining({ audience: 'coordinator' }), undefined, true);
    await tools.get('execution.work.block')!({ executionId: 'execution-1', workUnitId: 'unit-1', blockerId: 'secret', question: 'Missing credential', audience: 'human' });
    expect(execution.blockWork).toHaveBeenLastCalledWith(binding, 'unit-1', expect.objectContaining({ audience: 'human' }), undefined, true);
  });

  it('routes execution.work.answer to answerBlockerByCoordinator with the bound coordinator', async () => {
    const execution = service();
    const binding = { executionId: 'execution-1', projectId: 'project-1', slotId: 'orchestrator:lead', role: 'orchestrator' as const };
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'coordinator', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true, resolveCohortBinding: () => binding });
    const result = await tools.get('execution.work.answer')!({ executionId: 'execution-1', blockerId: 'blocker-1', answer: 'Write to a.txt.' });
    expect(result.isError).toBeFalsy();
    expect(execution.answerBlockerByCoordinator).toHaveBeenCalledWith(binding, 'blocker-1', 'Write to a.txt.');
  });

  it('denies execution.work.answer without an authorized bound route and forwards service rejections', async () => {
    const execution = service();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    // (1) Authorization denial: stale route identity → denied, service never touched.
    const stale = fakeServer();
    registerExecutionTools(stale.server as never, { sessionId: 'coordinator', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => false });
    const unauthorized = await stale.tools.get('execution.work.answer')!({ executionId: 'execution-1', blockerId: 'blocker-1', answer: 'x' });
    expect(unauthorized.isError).toBe(true);
    expect(text(unauthorized)).toContain('session MCP is not authorized for this live session');

    // (2) Missing binding: authorized route but no cohort binding → bound-denied, service never touched.
    const unbound = fakeServer();
    registerExecutionTools(unbound.server as never, { sessionId: 'coordinator', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true, resolveCohortBinding: () => undefined });
    const notBound = await unbound.tools.get('execution.work.answer')!({ executionId: 'execution-1', blockerId: 'blocker-1', answer: 'x' });
    expect(notBound.isError).toBe(true);
    expect(text(notBound)).toContain('not bound');
    expect(execution.answerBlockerByCoordinator).not.toHaveBeenCalled();

    const binding = { executionId: 'execution-1', projectId: 'project-1', slotId: 'orchestrator:lead', role: 'orchestrator' as const };
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'coordinator', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true, resolveCohortBinding: () => binding });

    // (3) Service rejection (e.g. a human-audience blocker a coordinator may NOT answer) → error text forwarded verbatim.
    execution.answerBlockerByCoordinator.mockResolvedValueOnce({ ok: false, code: 'DENIED', message: 'blocker is not coordinator-directed' } as never);
    const rejected = await tools.get('execution.work.answer')!({ executionId: 'execution-1', blockerId: 'blocker-1', answer: 'x' });
    expect(rejected.isError).toBe(true);
    expect(text(rejected)).toContain('blocker is not coordinator-directed');
    expect(execution.answerBlockerByCoordinator).toHaveBeenCalledWith(binding, 'blocker-1', 'x');

    // (4) Internal throw → sanitized MCP error, no leak of the underlying message.
    execution.answerBlockerByCoordinator.mockRejectedValueOnce(new Error('sensitive: internal token abc'));
    const thrown = await tools.get('execution.work.answer')!({ executionId: 'execution-1', blockerId: 'blocker-1', answer: 'x' });
    expect(thrown.isError).toBe(true);
    expect(text(thrown)).toBe('execution.work.answer failed: internal error.');
    expect(text(thrown)).not.toContain('sensitive');
    errorSpy.mockRestore();
  });

  it('describes claim as worker-only despite shared Job Team preapproval', () => {
    const { server, definitions } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'worker', projectId: 'project-1', service: service() as never, validateRouteIdentity: () => true });
    expect(definitions.get('execution.work.claim')).toMatchObject({
      description: expect.stringMatching(/^Worker\b/)
    });
    expect(definitions.get('execution.work.claim')).toMatchObject({
      description: expect.not.stringMatching(/coordinator|assign/i)
    });
  });

  it('reads only matching bound execution snapshot for coordinator session', async () => {
    const execution = service();
    const binding = { executionId: 'execution-1', projectId: 'project-1', slotId: 'orchestrator:lead', role: 'orchestrator' as const };
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'coordinator', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true, resolveCohortBinding: (_session, _project) => binding });
    const result = await tools.get('execution.snapshot')!({ executionId: 'execution-1', after: 3 });
    expect(result.isError).toBeFalsy();
    expect(execution.snapshotBound).toHaveBeenCalledWith(binding, 3);
    expect(execution.snapshot).not.toHaveBeenCalled();

    execution.snapshot.mockResolvedValueOnce(undefined as never);
    const denied = await tools.get('execution.snapshot')!({ executionId: 'execution-2' });
    expect(denied.isError).toBe(true);
    expect(JSON.parse(text(denied))).toMatchObject({ code: 'WRONG_AUTHORITY', remediation: expect.stringContaining('execution.snapshot') });
    expect(execution.snapshotBound).toHaveBeenCalledTimes(1);
    expect(execution.snapshot).not.toHaveBeenCalled();
  });

  it('returns typed cohort remediation instead of owner-scoped status or list', async () => {
    const execution = service();
    const binding = { executionId: 'execution-1', projectId: 'project-1', slotId: 'orchestrator:lead', role: 'orchestrator' as const };
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'coordinator', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true, resolveCohortBinding: () => binding });

    for (const [tool, input] of [['execution.status', { executionId: 'execution-1' }], ['execution.list', {}]] as const) {
      const result = await tools.get(tool)!(input);
      expect(result.isError).toBe(true);
      expect(JSON.parse(text(result))).toMatchObject({ code: 'WRONG_AUTHORITY', remediation: 'Use execution.snapshot for bound cohort execution' });
    }
    expect(execution.status).not.toHaveBeenCalled();
    expect(execution.list).not.toHaveBeenCalled();
  });

  it('projects bound snapshot to coordinator-safe execution fields', async () => {
    const execution = service();
    const binding = { executionId: 'execution-1', projectId: 'project-1', slotId: 'orchestrator:lead', role: 'orchestrator' as const };
    const internalRecord = {
      id: 'execution-1', state: 'RUNNING', stateVersion: 4, jobTitle: 'Ship',
      workUnits: [{ id: 'unit-1', state: 'CLAIMED', claimId: 'claim-1', claimGeneration: 3,
        task: 'Read README', baseline: { dirty: { 'private.txt': 'x'.repeat(75_000) } } }],
      callerPrincipalId: 'owner', effectiveOwnerPrincipalIds: ['recovery'], authorizationContext: { authorizationId: 'auth-secret' },
      authorizationContextDigest: 'auth-digest', requestDigest: 'request-digest', launchRequestId: 'launch-request',
      teamLaunchRequestId: 'team-launch-request', request: { version: 1 }, launchIntent: { secret: true },
      resolvedModels: [{ secret: true }], deliveries: [{ payload: { text: 'secret' } }]
    };
    execution.snapshotBound.mockResolvedValueOnce({
      execution: internalRecord, executions: [internalRecord], events: [{ sequence: 1, summary: 'ready' }],
      nextAfter: 1, truncated: false, artifacts: [{ id: 'artifact-1', name: 'result.md', content: 'secret' }], artifactsTruncated: false
    } as never);
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'coordinator', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true, resolveCohortBinding: () => binding });

    const payload = JSON.parse(text(await tools.get('execution.snapshot')!({ executionId: 'execution-1' })));
    expect(payload.execution).toMatchObject({ id: 'execution-1', state: 'RUNNING' });
    expect(JSON.stringify(payload).length).toBeLessThan(2_000);
    expect(internalRecord.workUnits[0].baseline.dirty['private.txt']).toHaveLength(75_000);
    for (const record of [payload.execution, ...payload.executions]) {
      expect(record.workUnits).toEqual([{ id: 'unit-1', state: 'CLAIMED', claimId: 'claim-1', claimGeneration: 3, task: 'Read README' }]);
    }
    expect(payload.events).toEqual([{ sequence: 1, summary: 'ready' }]);
    expect(payload.artifacts).toEqual([{ id: 'artifact-1', name: 'result.md' }]);
    for (const record of [payload.execution, ...payload.executions]) {
      for (const field of [
        'callerPrincipalId', 'effectiveOwnerPrincipalIds', 'authorizationContext', 'authorizationContextDigest',
        'requestDigest', 'launchRequestId', 'teamLaunchRequestId', 'request', 'launchIntent', 'resolvedModels', 'deliveries'
      ]) expect(record).not.toHaveProperty(field);
    }
  });

  it('route-binds delivery pull and ack to exact cohort execution project and slot', async () => {
    const execution = service();
    const binding = { executionId: 'execution-1', projectId: 'project-1', slotId: 'slot-1', role: 'worker' as const };
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'worker-session', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true, resolveCohortBinding: () => binding });
    const pulled = await tools.get('execution.delivery.pull')!({ executionId: 'forged', slotId: 'forged' });
    const acked = await tools.get('execution.delivery.ack')!({ executionId: 'forged', slotId: 'forged', deliveryId: 'delivery-1', leaseId: 'lease-1', delivered: true });
    expect(pulled.isError).toBeFalsy();
    expect(JSON.parse(text(pulled))).toBeNull();
    expect(acked.isError).toBeFalsy();
    expect(execution.pullDelivery).toHaveBeenCalledWith(binding);
    expect(execution.ackDelivery).toHaveBeenCalledWith(binding, 'delivery-1', 'lease-1', { delivered: true, error: undefined });
  });

  it('denies delivery pull across unbound execution routes', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'worker-session', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true, resolveCohortBinding: () => undefined });
    await expect(tools.get('execution.delivery.pull')!({})).resolves.toMatchObject({ isError: true });
    expect(execution.pullDelivery).not.toHaveBeenCalled();
  });

  it('denies delivery routes without live route identity or matching execution binding', async () => {
    const execution = service();
    const missingSession = fakeServer();
    registerExecutionTools(missingSession.server as never, { projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });
    await expect(missingSession.tools.get('execution.delivery.ack')!({ deliveryId: 'delivery-1', leaseId: 'lease-1', delivered: false, error: 'offline' }))
      .resolves.toMatchObject({ isError: true });

    const mismatched = fakeServer();
    registerExecutionTools(mismatched.server as never, {
      sessionId: 'worker', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true,
      resolveCohortBinding: () => ({ executionId: 'execution-2', projectId: 'project-1', slotId: 'slot-1', role: 'worker' })
    });
    const denied = await mismatched.tools.get('execution.work.claim')!({ executionId: 'execution-1', workUnitId: 'unit-1' });
    expect(denied).toMatchObject({ isError: true });
    expect(text(denied)).toContain('not bound');
    expect(execution.ackDelivery).not.toHaveBeenCalled();
    expect(execution.claimWork).not.toHaveBeenCalled();
  });

  it('returns empty delivery pulls and explicit ack failures without losing error detail', async () => {
    const execution = service();
    execution.ackDelivery.mockResolvedValue({ ok: false, code: 'LEASE_LOST', message: 'delivery lease expired' } as never);
    const binding = { executionId: 'execution-1', projectId: 'project-1', slotId: 'slot-1', role: 'worker' as const };
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'worker', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true, resolveCohortBinding: () => binding });
    const pulled = await tools.get('execution.delivery.pull')!({});
    const acked = await tools.get('execution.delivery.ack')!({ deliveryId: 'delivery-1', leaseId: 'lease-1', delivered: false, error: 'worker offline' });
    expect(JSON.parse(text(pulled))).toBeNull();
    expect(acked).toMatchObject({ isError: true });
    expect(text(acked)).toContain('delivery lease expired');
    expect(execution.ackDelivery).toHaveBeenCalledWith(binding, 'delivery-1', 'lease-1', { delivered: false, error: 'worker offline' });
  });

  it('denies recovery coordinator tools until effective-owner monitor binding is durable', async () => {
    const execution = service();
    const recovery = { executionId: 'execution-1', projectId: 'project-1', slotId: 'orchestrator:recovery', role: 'orchestrator' as const };
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, {
      sessionId: 'recovery-session', projectId: 'project-1', service: execution as never,
      validateRouteIdentity: () => true,
      resolveCohortBinding: () => recovery,
      validateRecoveryBinding: vi.fn(async () => false)
    });

    const result = await tools.get('execution.plan.register')!({ executionId: 'execution-1', workUnits: [{ id: 'a', title: 'A', task: 'A', dependencies: [] }] });
    expect(result.isError).toBe(true);
    expect(execution.registerPlan).not.toHaveBeenCalled();
  });

  it('exposes coordinator source and plan tools only through bound execution authority', async () => {
    const execution = service();
    const binding = { executionId: 'execution-1', projectId: 'project-1', slotId: 'lead', role: 'orchestrator' as const };
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'coordinator', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true, resolveCohortBinding: () => binding });
    await tools.get('execution.plan.register')!({ executionId: 'execution-1', workUnits: [{ id: 'a', title: 'A', task: 'A', dependencies: [] }] });
    await tools.get('execution.source.list')!({ executionId: 'execution-1', offset: 0, limit: 10 });
    await tools.get('execution.source.read')!({ executionId: 'execution-1', sourceId: 'source-1', offset: 0, maxBytes: 1024 });
    expect(execution.registerPlan).toHaveBeenCalledWith(binding, [{ id: 'a', title: 'A', task: 'A', dependencies: [] }]);
    expect(execution.listSources).toHaveBeenCalledWith(binding, { offset: 0, limit: 10 });
    expect(execution.readSource).toHaveBeenCalledWith(binding, 'source-1', { offset: 0, maxBytes: 1024 });
  });

  it('uses route identity and project, never caller-supplied authority', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });
    const started = await tools.get('execution.start')!({
      version: 1, teamId: 'team-1', launchRequestId: 'request-1', jobTitle: 'Ship', slots: [{ initialTask: 'Run tests' }]
    });
    await tools.get('execution.list')!({});
    await tools.get('execution.events')!({ executionId: 'execution-1', after: 1 });
    expect(started.isError).toBeFalsy();
    expect(execution.start).toHaveBeenCalledWith('session-1', 'project-1', expect.objectContaining({ teamId: 'team-1' }), undefined);
    expect(execution.list).toHaveBeenCalledWith('session-1', 'project-1');
    expect(execution.events).toHaveBeenCalledWith('session-1', 'project-1', 'execution-1', 1, 100);
    await tools.get('execution.mint_resume_grant')!({ executionId: 'execution-1' });
    expect(execution.mintResumeGrant).toHaveBeenCalledWith('session-1', 'project-1', 'execution-1');
    await tools.get('execution.event')!({ executionId: 'execution-1', eventId: 'event-1', type: 'blocker', severity: 'warning', summary: 'Need answer', blocker: { question: 'Ship?' } });
    expect(execution.reportEvent).toHaveBeenCalledWith('session-1', 'project-1', 'execution-1', expect.objectContaining({ id: 'event-1', type: 'blocker' }));
  });

  it('returns successful status and revocation results and applies event cursor defaults', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });
    const status = await tools.get('execution.status')!({ executionId: 'execution-1' });
    const revoked = await tools.get('execution.revoke_resume_grant')!({ executionId: 'execution-1', effectiveOwnerPrincipalId: 'replacement' });
    await tools.get('execution.events')!({ executionId: 'execution-1' });
    expect(JSON.parse(text(status))).toMatchObject({ id: 'execution-1', state: 'RUNNING' });
    expect(JSON.parse(text(revoked))).toEqual({ revoked: 1 });
    expect(execution.revokeResumeGrant).toHaveBeenCalledWith('session-1', 'project-1', 'execution-1', 'replacement');
    expect(execution.events).toHaveBeenCalledWith('session-1', 'project-1', 'execution-1', 0, 100);
  });

  it('projects status list and snapshot execution records without delivery-private state', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });

    const status = JSON.parse(text(await tools.get('execution.status')!({ executionId: 'execution-1' })));
    const list = JSON.parse(text(await tools.get('execution.list')!({})));
    const snapshot = JSON.parse(text(await tools.get('execution.snapshot')!({ executionId: 'execution-1' })));

    for (const record of [status, list[0], snapshot.execution, snapshot.executions[0]]) {
      expect(record).toMatchObject({ id: 'execution-1', jobTitle: 'Ship', state: 'RUNNING' });
      expect(record).not.toHaveProperty('deliveries');
    }
    for (const response of [status, list, snapshot]) {
      const serialized = JSON.stringify(response);
      expect(serialized).not.toContain('secret response');
      expect(serialized).not.toContain('worker-principal');
      expect(serialized).not.toContain('worker-authorization');
      expect(serialized).not.toContain('secret-lease');
      expect(serialized).not.toContain('private delivery error');
    }
  });

  it('matches exported execution v1 public start and resume-binding contract', async () => {
    const fixture = JSON.parse(await readFile(contractFixturePath, 'utf8')) as {
      version: number;
      tools: {
        'execution.start': { success: { result: object }; failure: { isError: boolean; text: string } };
        'execution.resume_binding': { input: { executionId: string; token: string }; success: { result: object }; failure: { isError: boolean; text: string } };
      };
    };
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });

    const started = await tools.get('execution.start')!({
      version: fixture.version, teamId: 'team-1', launchRequestId: 'request-1', slots: [{ initialTask: 'Run tests' }]
    });
    const resumed = await tools.get('execution.resume_binding')!(fixture.tools['execution.resume_binding'].input);
    expect(JSON.parse(text(started))).toMatchObject(fixture.tools['execution.start'].success.result);
    expect(JSON.parse(text(resumed))).toEqual(fixture.tools['execution.resume_binding'].success.result);

    const failedExecution = {
      ...execution,
      start: vi.fn(async () => ({ ok: false as const, code: 'DENIED', message: 'team launch denied' })),
      resumeBinding: vi.fn(async () => ({ ok: false as const, code: 'NOT_FOUND', message: 'execution resume grant is not current' }))
    };
    const failed = fakeServer();
    registerExecutionTools(failed.server as never, { sessionId: 'session-1', projectId: 'project-1', service: failedExecution as never, validateRouteIdentity: () => true });
    const failedStart = await failed.tools.get('execution.start')!({
      version: fixture.version, teamId: 'team-1', launchRequestId: 'request-2', slots: [{ initialTask: 'Run tests' }]
    });
    const failedResume = await failed.tools.get('execution.resume_binding')!(fixture.tools['execution.resume_binding'].input);
    expect({ isError: failedStart.isError, text: text(failedStart) }).toEqual(fixture.tools['execution.start'].failure);
    expect({ isError: failedResume.isError, text: text(failedResume) }).toEqual(fixture.tools['execution.resume_binding'].failure);
  });

  it('publishes a strict public execution.start schema', () => {
    const { server, definitions } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: service() as never, validateRouteIdentity: () => true });
    const inputSchema = (definitions.get('execution.start') as { inputSchema: { safeParse(value: unknown): { success: boolean } } }).inputSchema;
    const valid = {
      version: 1, teamId: 'team-1', launchRequestId: 'request-1', slots: [{ initialTask: 'Run tests' }],
      workflow: {
        schemaVersion: 1, profileId: 'implementation', profileVersion: '1',
        controller: { personaId: 'controller', slotId: 'orchestrator:controller' },
        workers: [{ role: 'worker', personaId: 'worker', slotId: '0:worker:0' }],
        supportedRequestVersions: [1]
      }
    };
    expect(inputSchema.safeParse(valid).success).toBe(true);
    expect(inputSchema.safeParse({ ...valid, worktree: true }).success).toBe(true);
    expect(inputSchema.safeParse({ ...valid, target: { kind: 'project-root' } }).success).toBe(true);
    expect(inputSchema.safeParse({ ...valid, target: { kind: 'worktree', branch: 'feat/x' } }).success).toBe(true);
    expect(inputSchema.safeParse({ ...valid, target: { kind: 'worktree', branch: 'feat/x', path: '/tmp/x' } }).success).toBe(false);
    expect(inputSchema.safeParse({ ...valid, target: { kind: 'path', path: '/tmp/x' } }).success).toBe(false);
    expect(inputSchema.safeParse({ requestPath: '/Users/me/.zcc/execution-requests/request.json' }).success).toBe(true);
    for (const invalid of [
      { ...valid, modelTier: 'HIGH' },
      { ...valid, slots: [{ initialTask: 'Run tests', modelTier: 'HIGH' }] },
      { ...valid, workflow: { ...valid.workflow, modelTier: 'HIGH' } },
      { ...valid, workflow: { ...valid.workflow, controller: { ...valid.workflow.controller, modelTier: 'HIGH' } } },
      { ...valid, workflow: { ...valid.workflow, workers: [{ ...valid.workflow.workers[0], modelTier: 'HIGH' }] } },
      { ...valid, requestPath: '/Users/me/.zcc/execution-requests/request.json' }
    ]) expect(inputSchema.safeParse(invalid).success).toBe(false);
  });

  it('forwards bounded lifecycle event metadata without consumer semantics', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });
    await tools.get('execution.event')!({
      executionId: 'execution-1', eventId: 'event-1', producerRole: 'worker', type: 'progress', severity: 'info', summary: 'Half done',
      attention: false, progress: { completed: 1, total: 2 }, references: [{ label: 'result', uri: 'artifact://result.json' }]
    });
    expect(execution.reportEvent).toHaveBeenCalledWith('session-1', 'project-1', 'execution-1', expect.objectContaining({
      producerRole: 'worker', attention: false, progress: { completed: 1, total: 2 }, references: [{ label: 'result', uri: 'artifact://result.json' }]
    }));
  });

  it('routes retained recovery controls through authenticated route scope', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });
    await tools.get('execution.stop')!({ executionId: 'execution-1', expectedStateVersion: 4 });
    await tools.get('execution.retry')!({ executionId: 'execution-1', expectedStateVersion: 4 });
    await tools.get('execution.resume_run')!({ executionId: 'execution-1', expectedStateVersion: 4 });
    await tools.get('execution.relaunch_retained_plan')!({ executionId: 'execution-1', expectedStateVersion: 4 });
    await tools.get('execution.recover_retained')!({ executionId: 'execution-1', expectedStateVersion: 4, mode: 'exact-native' });
    await tools.get('execution.respond')!({ executionId: 'execution-1', expectedStateVersion: 5, slotId: 'slot-1', message: 'Answer' });
    await tools.get('execution.resume')!({ executionId: 'execution-1', expectedStateVersion: 6, slotId: 'slot-1', message: 'Continue' });
    expect(execution.stop).toHaveBeenCalledWith('session-1', 'project-1', 'execution-1', 4);
    expect(execution.retry).toHaveBeenCalledWith('session-1', 'project-1', 'execution-1', 4);
    expect(execution.resumeRun).toHaveBeenCalledWith('session-1', 'project-1', 'execution-1', 4, false);
    expect(execution.recoverRetained).toHaveBeenCalledWith('session-1', 'project-1', 'execution-1', 4, 'fresh-plan');
    expect(execution.recoverRetained).toHaveBeenCalledWith('session-1', 'project-1', 'execution-1', 4, 'exact-native');
    expect(execution.respond).toHaveBeenCalledWith('session-1', 'project-1', 'execution-1', 5, 'slot-1', 'Answer');
    expect(execution.resume).toHaveBeenCalledWith('session-1', 'project-1', 'execution-1', 6, 'slot-1', 'Continue');
  });

  it('describes fresh-plan recovery tools as launching a NEW cohort, never as resume', () => {
    const { server, definitions } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: service() as never, validateRouteIdentity: () => true });
    const describeTool = (name: string) => (definitions.get(name) as { description: string }).description;

    expect(describeTool('execution.relaunch_retained_plan')).toContain('NEW cohort');
    expect(describeTool('execution.resume_run')).toContain('NEW cohort');

    const recover = describeTool('execution.recover_retained');
    expect(recover).toMatch(/fresh-plan[^.]*NEW cohort/);
    expect(recover).toMatch(/exact-native[^.]*resumes the existing agents/);
    expect(recover.replace(/resumes the existing agents/, '')).not.toMatch(/resume/i);

    // relaunch only negates resume. Resume grants, handoffs and live-slot messages resume existing work, not a new cohort.
    const mayMentionResume = /^(execution\.work\.answer|execution\.resume|execution\.resume_run|execution\.relaunch_retained_plan|execution\.recover_retained|execution\.resume_binding|execution\.mint_resume_grant|execution\.revoke_resume_grant|execution_handoff_.*|execute_execution_.*|request_execution_.*)$/;
    const stray = [...definitions.keys()].filter((name) => /resume/i.test(describeTool(name)) && !mayMentionResume.test(name));
    expect(stray).toEqual([]);
  });

  it('forwards worktree and per-unit requires on execution.start', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });
    const unit = { id: 'u1', title: 'T', task: 'do', dependencies: [], requires: { skills: ['review'], mcpServers: ['repo'] } };
    await tools.get('execution.start')!({ version: 1, teamId: 'team-1', launchRequestId: 'request-1', slots: [{ initialTask: 'work' }], worktree: true, workUnits: [unit] });
    expect(execution.start).toHaveBeenLastCalledWith('session-1', 'project-1', expect.objectContaining({ worktree: true, workUnits: [unit] }), undefined);
    await tools.get('execution.start')!({ version: 1, teamId: 'team-1', launchRequestId: 'request-2', slots: [{ initialTask: 'work' }] });
    expect(execution.start.mock.calls.at(-1)![2]).not.toHaveProperty('worktree');
    expect(execution.start.mock.calls.at(-1)![2]).not.toHaveProperty('target');
    await tools.get('execution.start')!({ version: 1, teamId: 'team-1', launchRequestId: 'request-3', slots: [{ initialTask: 'work' }], target: { kind: 'worktree', branch: 'feat' } });
    expect(execution.start).toHaveBeenLastCalledWith('session-1', 'project-1', expect.objectContaining({ target: { kind: 'worktree', branch: 'feat' } }), undefined);
  });

  it('denies retained recovery controls on stale route identity and surfaces service failures', async () => {
    const stale = service();
    const a = fakeServer();
    registerExecutionTools(a.server as never, { sessionId: 'session-1', projectId: 'project-1', service: stale as never, validateRouteIdentity: () => false });
    for (const name of ['execution.recover_retained', 'execution.relaunch_retained_plan', 'execution.resume_run']) {
      const result = await a.tools.get(name)!({ executionId: 'execution-1', expectedStateVersion: 4, mode: 'fresh-plan' });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain('not authorized');
    }
    expect(stale.recoverRetained).not.toHaveBeenCalled();
    expect(stale.resumeRun).not.toHaveBeenCalled();

    const failing = service();
    const fail = { ok: false as const, code: 'CONFLICT', message: 'stale execution state' } as never;
    failing.recoverRetained.mockResolvedValue(fail);
    failing.resumeRun.mockResolvedValue(fail);
    const b = fakeServer();
    registerExecutionTools(b.server as never, { sessionId: 'session-1', projectId: 'project-1', service: failing as never, validateRouteIdentity: () => true });
    await tools_failure(b.tools, 'execution.relaunch_retained_plan', {});
    await tools_failure(b.tools, 'execution.resume_run', { replay: true });
    expect(failing.resumeRun).toHaveBeenCalledWith('session-1', 'project-1', 'execution-1', 4, true);
  });

  it('returns exact-native compatibility rejection without relaunching fresh-plan', async () => {
    const execution = service();
    execution.recoverRetained.mockResolvedValueOnce({
      ok: false, code: 'NO_RESTORABLE_SLOTS', message: 'exact-native recovery requires at least one restorable native slot'
    });
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });

    const result = await tools.get('execution.recover_retained')!({ executionId: 'execution-1', expectedStateVersion: 4, mode: 'exact-native' });

    expect(result).toMatchObject({ isError: true });
    expect(text(result)).toContain('exact-native recovery requires at least one restorable native slot');
    expect(execution.recoverRetained).toHaveBeenCalledExactlyOnceWith('session-1', 'project-1', 'execution-1', 4, 'exact-native');
  });

  describe('Modern thread owner control', () => {
    const modernOwner = (ownerLive: boolean | (() => Promise<boolean>) = true, execution = service(), sessionId = 'thread-1') => {
      const { server, tools } = fakeServer();
      registerExecutionTools(server as never, {
        sessionId, projectId: 'project-1', service: execution as never, reportKind: 'thread',
        validateRouteIdentity: () => false,
        validateOwnerRouteIdentity: typeof ownerLive === 'function' ? ownerLive : async () => ownerLive
      });
      return { execution, tools };
    };

    it('lets a live Modern thread owner read status, list, events, stop, and reply to a slot', async () => {
      const { execution, tools } = modernOwner();
      expect((await tools.get('execution.status')!({ executionId: 'execution-1' })).isError).toBeFalsy();
      expect(execution.status).toHaveBeenCalledWith('thread-1', 'project-1', 'execution-1');
      expect((await tools.get('execution.list')!({})).isError).toBeFalsy();
      expect(execution.list).toHaveBeenCalledWith('thread-1', 'project-1');
      expect((await tools.get('execution.events')!({ executionId: 'execution-1', after: 2 })).isError).toBeFalsy();
      expect(execution.events).toHaveBeenCalledWith('thread-1', 'project-1', 'execution-1', 2, 100);
      expect((await tools.get('execution.stop')!({ executionId: 'execution-1', expectedStateVersion: 4 })).isError).toBeFalsy();
      expect(execution.stop).toHaveBeenCalledWith('thread-1', 'project-1', 'execution-1', 4);
      expect((await tools.get('execution.respond')!({ executionId: 'execution-1', expectedStateVersion: 4, slotId: 's', message: 'go' })).isError).toBeFalsy();
      expect(execution.respond).toHaveBeenCalledWith('thread-1', 'project-1', 'execution-1', 4, 's', 'go');
    });

    it('denies an unverified or forged route without touching the service', async () => {
      const execution = service();
      const { tools } = modernOwner(false, execution, 'forged-thread');
      for (const [name, input] of [
        ['execution.status', { executionId: 'execution-1' }],
        ['execution.list', {}],
        ['execution.events', { executionId: 'execution-1' }],
        ['execution.stop', { executionId: 'execution-1', expectedStateVersion: 4 }],
        ['execution.respond', { executionId: 'execution-1', expectedStateVersion: 4, slotId: 's', message: 'go' }]
      ] as const) {
        const result = await tools.get(name)!(input);
        expect(result.isError, name).toBe(true);
        expect(text(result), name).toContain('not authorized for this live session');
      }
      expect(execution.status).not.toHaveBeenCalled();
      expect(execution.list).not.toHaveBeenCalled();
      expect(execution.events).not.toHaveBeenCalled();
      expect(execution.stop).not.toHaveBeenCalled();
      expect(execution.respond).not.toHaveBeenCalled();
    });

    const recoveryCalls = [
      ['execution.retry', { executionId: 'execution-1', expectedStateVersion: 4 }, 'retry', ['thread-1', 'project-1', 'execution-1', 4]],
      ['execution.recover_retained', { executionId: 'execution-1', expectedStateVersion: 4, mode: 'exact-native' }, 'recoverRetained', ['thread-1', 'project-1', 'execution-1', 4, 'exact-native']],
      ['execution.relaunch_retained_plan', { executionId: 'execution-1', expectedStateVersion: 4 }, 'recoverRetained', ['thread-1', 'project-1', 'execution-1', 4, 'fresh-plan']],
      ['execution.resume_run', { executionId: 'execution-1', expectedStateVersion: 4 }, 'resumeRun', ['thread-1', 'project-1', 'execution-1', 4, false]],
      ['execution.resume', { executionId: 'execution-1', expectedStateVersion: 4, slotId: 's', message: 'go' }, 'resume', ['thread-1', 'project-1', 'execution-1', 4, 's', 'go']]
    ] as const;

    it('lets a live Modern thread owner retry, recover, relaunch, and resume its run', async () => {
      for (const [name, input, method, args] of recoveryCalls) {
        const { execution, tools } = modernOwner();
        expect((await tools.get(name)!(input)).isError, name).toBeFalsy();
        expect(execution[method], name).toHaveBeenCalledWith(...args);
      }
    });

    it('denies retry, recovery, relaunch, and resume on a forged route without touching the service', async () => {
      for (const [name, input, method] of recoveryCalls) {
        const { execution, tools } = modernOwner(false, service(), 'forged-thread');
        const result = await tools.get(name)!(input);
        expect(result.isError, name).toBe(true);
        expect(text(result), name).toContain('not authorized for this live session');
        expect(execution[method], name).not.toHaveBeenCalled();
      }
    });

    it('still lets the record-level principal check refuse a non-owner caller', async () => {
      const execution = {
        ...service(),
        status: vi.fn(async () => undefined),
        stop: vi.fn(async () => ({ ok: false as const, code: 'NOT_FOUND', message: 'execution not found for caller' }))
      };
      const { tools } = modernOwner(true, execution as never, 'other-thread');
      const status = await tools.get('execution.status')!({ executionId: 'execution-1' });
      expect(text(status)).toBe('execution.status failed: execution not found for caller.');
      expect(execution.status).toHaveBeenCalledWith('other-thread', 'project-1', 'execution-1');
      const stop = await tools.get('execution.stop')!({ executionId: 'execution-1', expectedStateVersion: 4 });
      expect(text(stop)).toBe('execution.stop failed: execution not found for caller');
    });

    it('keeps execution.status off cohort workers even when the owner gate passes', async () => {
      const execution = service();
      const { server, tools } = fakeServer();
      registerExecutionTools(server as never, {
        sessionId: 'worker-1', projectId: 'project-1', service: execution as never,
        validateRouteIdentity: () => true, validateOwnerRouteIdentity: async () => true,
        resolveCohortBinding: () => ({ executionId: 'execution-1', projectId: 'project-1', slotId: 'slot-1' }) as never
      });
      const result = await tools.get('execution.status')!({ executionId: 'execution-1' });
      expect(text(result)).toContain('WRONG_AUTHORITY');
      expect(execution.status).not.toHaveBeenCalled();
    });
  });

  it('rejects stale route identity before every execution operation', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => false });
    const result = await tools.get('execution.list')!({});
    expect(result.isError).toBe(true);
    expect(text(result)).toContain('session MCP is not authorized for this live session');
    expect(execution.list).not.toHaveBeenCalled();
  });

  it('rejects stale route identity across every registered route-scoped operation', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'stale-session', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => false });
    const args: Record<string, Record<string, unknown>> = {
      'execution.plan.register': { executionId: 'execution-1', workUnits: [{ id: 'unit-1', title: 'Unit', task: 'Do it', dependencies: [] }] },
      'execution.work.claim': { executionId: 'execution-1', workUnitId: 'unit-1' },
      'execution.work.assign': { executionId: 'execution-1', workUnitId: 'unit-1', assignedSlotId: 'slot-1' },
      'execution.work.complete': { executionId: 'execution-1', workUnitId: 'unit-1', result: 'done' },
      'execution.work.fail': { executionId: 'execution-1', workUnitId: 'unit-1', failure: 'failed' },
      'execution.work.block': { executionId: 'execution-1', workUnitId: 'unit-1', blockerId: 'blocker-1', question: 'Need input?' },
      'execution.work.release': { executionId: 'execution-1', workUnitId: 'unit-1' },
      'execution.work.retry': { executionId: 'execution-1', workUnitId: 'unit-1' },
      'execution.delivery.pull': {},
      'execution.delivery.ack': { deliveryId: 'delivery-1', leaseId: 'lease-1', delivered: true },
      'execution.source.list': { executionId: 'execution-1' },
      'execution.source.read': { executionId: 'execution-1', sourceId: 'source-1' },
      'execution.start': { version: 1, teamId: 'team-1', launchRequestId: 'request-1', slots: [{ initialTask: 'Work' }] },
      'execution.status': { executionId: 'execution-1' },
      'execution.resume_binding': { executionId: 'execution-1', token: 'token' },
      'execution.mint_resume_grant': { executionId: 'execution-1' },
      'execution.revoke_resume_grant': { executionId: 'execution-1' },
      'execution.list': {},
      'execution.events': { executionId: 'execution-1' },
      'execution.snapshot': { executionId: 'execution-1' },
      'execution.event': { executionId: 'execution-1', eventId: 'event-1', type: 'progress', severity: 'info', summary: 'Working' },
      'execution.stop': { executionId: 'execution-1', expectedStateVersion: 1 },
      'execution.complete': { executionId: 'execution-1', summary: 'Done' },
      'execution.retry': { executionId: 'execution-1', expectedStateVersion: 1 },
      'execution.respond': { executionId: 'execution-1', expectedStateVersion: 1, slotId: 'slot-1', message: 'Answer' },
      'execution.resume': { executionId: 'execution-1', expectedStateVersion: 1, slotId: 'slot-1', message: 'Continue' },
      'execution.artifact.put': { executionId: 'execution-1', name: 'result.md', mediaType: 'text/markdown', content: 'done' },
      'execution.artifact.list': { executionId: 'execution-1' }
    };
    for (const [name, handler] of tools) {
      const result = await handler(args[name] ?? {});
      expect(result, name).toMatchObject({ isError: true });
      expect(text(result), name).toContain('session MCP is not authorized for this live session');
    }
    for (const dependency of Object.values(execution)) expect(dependency).not.toHaveBeenCalled();
  });

  it('returns bound-service failures without falling back to caller-supplied authority', async () => {
    const execution = service();
    const deniedResult = { ok: false as const, code: 'DENIED', message: 'role is not authorized' };
    for (const name of ['registerPlan', 'claimWork', 'assignWork', 'completeWork', 'failWork', 'blockWork', 'releaseWork', 'retryWork', 'listSources', 'readSource', 'reportBoundEvent', 'putBoundArtifact', 'listBoundArtifacts', 'completeByCoordinatorBinding'] as const) {
      execution[name].mockResolvedValue(deniedResult as never);
    }
    const binding = { executionId: 'execution-1', projectId: 'project-1', slotId: 'slot-1', role: 'worker' as const };
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'worker', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true, resolveCohortBinding: () => binding });
    const cases = [
      ['execution.plan.register', { executionId: 'execution-1', workUnits: [{ id: 'unit-1', title: 'Unit', task: 'Do it', dependencies: [] }] }],
      ['execution.work.claim', { executionId: 'execution-1', workUnitId: 'unit-1' }],
      ['execution.work.assign', { executionId: 'execution-1', workUnitId: 'unit-1', assignedSlotId: 'slot-1' }],
      ['execution.work.complete', { executionId: 'execution-1', workUnitId: 'unit-1', result: 'done' }],
      ['execution.work.fail', { executionId: 'execution-1', workUnitId: 'unit-1', failure: 'failed', failureCode: 'TRANSIENT' }],
      ['execution.work.block', { executionId: 'execution-1', workUnitId: 'unit-1', blockerId: 'blocker-1', question: 'Need input?' }],
      ['execution.work.release', { executionId: 'execution-1', workUnitId: 'unit-1' }],
      ['execution.work.retry', { executionId: 'execution-1', workUnitId: 'unit-1' }],
      ['execution.source.list', { executionId: 'execution-1' }],
      ['execution.source.read', { executionId: 'execution-1', sourceId: 'source-1' }],
      ['execution.event', { executionId: 'execution-1', eventId: 'event-1', type: 'progress', severity: 'info', summary: 'Working' }],
      ['execution.artifact.put', { executionId: 'execution-1', name: 'result.md', mediaType: 'text/markdown', content: 'done' }],
      ['execution.artifact.list', { executionId: 'execution-1' }],
      ['execution.complete', { executionId: 'execution-1', summary: 'Done' }]
    ] as const;
    for (const [name, input] of cases) {
      const result = await tools.get(name)!(input);
      expect(result, name).toMatchObject({ isError: true });
      expect(text(result), name).toContain('role is not authorized');
    }
    expect(execution.failWork).toHaveBeenCalledWith(binding, 'unit-1', 'failed', 'TRANSIENT', undefined, true, undefined);
  });

  it('maps unbound service failures and missing reads to explicit tool errors', async () => {
    const execution = service();
    const failed = { ok: false as const, code: 'DENIED', message: 'not permitted' };
    execution.status.mockResolvedValue(undefined as never);
    execution.snapshot.mockRejectedValue('snapshot unavailable');
    execution.reportEvent.mockResolvedValue(failed as never);
    execution.stop.mockResolvedValue(failed as never);
    execution.completeByCoordinator.mockResolvedValue(failed as never);
    execution.retry.mockResolvedValue(failed as never);
    execution.respond.mockResolvedValue(failed as never);
    execution.resume.mockResolvedValue(failed as never);
    execution.putArtifact.mockResolvedValue(failed as never);
    execution.listArtifacts.mockResolvedValue(undefined as never);
    execution.mintResumeGrant.mockResolvedValue(failed as never);
    execution.revokeResumeGrant.mockResolvedValue(failed as never);
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'owner', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });
    const cases = [
      ['execution.status', { executionId: 'execution-1' }, 'execution not found'],
      ['execution.snapshot', { executionId: 'execution-1' }, 'snapshot unavailable'],
      ['execution.event', { executionId: 'execution-1', eventId: 'event-1', type: 'progress', severity: 'info', summary: 'Working' }, 'not permitted'],
      ['execution.stop', { executionId: 'execution-1', expectedStateVersion: 1 }, 'not permitted'],
      ['execution.complete', { executionId: 'execution-1', summary: 'Done' }, 'not permitted'],
      ['execution.retry', { executionId: 'execution-1', expectedStateVersion: 1 }, 'not permitted'],
      ['execution.respond', { executionId: 'execution-1', expectedStateVersion: 1, slotId: 'slot-1', message: 'Answer' }, 'not permitted'],
      ['execution.resume', { executionId: 'execution-1', expectedStateVersion: 1, slotId: 'slot-1', message: 'Continue' }, 'not permitted'],
      ['execution.artifact.put', { executionId: 'execution-1', name: 'result.md', mediaType: 'text/markdown', content: 'done' }, 'not permitted'],
      ['execution.artifact.list', { executionId: 'execution-1' }, 'execution not found'],
      ['execution.mint_resume_grant', { executionId: 'execution-1' }, 'not permitted'],
      ['execution.revoke_resume_grant', { executionId: 'execution-1' }, 'not permitted']
    ] as const;
    for (const [name, input, message] of cases) {
      const result = await tools.get(name)!(input);
      expect(result, name).toMatchObject({ isError: true });
      expect(text(result), name).toContain(message);
    }
  });

  it('returns bounded snapshot metadata without artifact content', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });
    const result = await tools.get('execution.snapshot')!({ executionId: 'execution-1', after: 4 });
    expect(execution.snapshot).toHaveBeenCalledWith('session-1', 'project-1', 'execution-1', 4);
    expect(JSON.parse(text(result))).toMatchObject({ nextAfter: 0, artifacts: [{ id: 'artifact-1', name: 'result.md' }] });
    expect(text(result)).not.toContain('secret');
  });

  it('allowlists assembled result units so nested structured output never reaches MCP', async () => {
    const execution = service();
    execution.status.mockResolvedValue({
      id: 'execution-1', state: 'COMPLETED', deliveries: [], workUnits: [],
      assembledResult: {
        version: 1, outcome: 'success', summary: 'done',
        units: [{ id: 'unit-1', title: 'Unit', state: 'COMPLETED', result: 'safe', structuredResult: { token: 'nested-secret' }, injected: 'also-secret' }],
        failures: [], artifacts: [], verification: [], usage: { version: 1, completeness: 'complete', observationCount: 0, gapCount: 0, byRole: [] }, digest: `sha256:${'1'.repeat(64)}`
      }
    } as never);
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });
    const payload = JSON.parse(text(await tools.get('execution.status')!({ executionId: 'execution-1', mode: 'full' })));
    expect(payload.assembledResult.units).toEqual([{ id: 'unit-1', title: 'Unit', state: 'COMPLETED', result: 'safe' }]);
    expect(JSON.stringify(payload)).not.toContain('nested-secret');
    expect(JSON.stringify(payload)).not.toContain('also-secret');
  });

  it('returns artifact metadata only from list tool', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });
    const result = await tools.get('execution.artifact.list')!({ executionId: 'execution-1' });
    expect(JSON.parse(text(result))).toEqual([{ id: 'artifact-1' }]);
    expect(text(result)).not.toContain('secret');
  });

  it('preserves non-object artifact list entries while redacting object content', async () => {
    const execution = service();
    execution.listArtifacts.mockResolvedValue([null, 'external', { id: 'artifact-1', content: 'secret' }] as never);
    const { server, tools } = fakeServer();
    registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });
    const result = await tools.get('execution.artifact.list')!({ executionId: 'execution-1' });
    expect(JSON.parse(text(result))).toEqual([null, 'external', { id: 'artifact-1' }]);
  });

  it('uses one approved handoff only from exact target route', async () => {
    const execution = service();
    const { server, tools } = fakeServer();
    const dir = await mkdtemp(join(tmpdir(), 'zcc-handoff-mcp-'));
    try {
      const handoffs = createExecutionHandoffStore({ filePath: join(dir, 'handoffs.json'), token: () => 'opaque-token' });
      registerExecutionTools(server as never, {
        sessionId: 'source', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true,
        handoffs, validateHandoffTarget: (_source, target) => target === 'target', approveHandoff: async () => true
      });
      const minted = await tools.get('request_execution_handoff')!({ targetSessionId: 'target', executionId: 'execution-1', operations: ['execution.control'] });
      const { token } = JSON.parse(text(minted)) as { token: string };
      const rejected = await tools.get('execute_execution_handoff')!({ token, executionId: 'execution-1', expectedStateVersion: 4, action: 'stop' });
      expect(rejected.isError).toBe(true);
      const target = fakeServer();
      registerExecutionTools(target.server as never, {
        sessionId: 'target', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true,
        handoffs, validateHandoffTarget: () => true, approveHandoff: async () => true
      });
      const executed = await target.tools.get('execute_execution_handoff')!({ token, executionId: 'execution-1', expectedStateVersion: 4, action: 'stop' });
      expect(executed.isError).toBeFalsy();
      expect(execution.controlWithHandoff).toHaveBeenCalledWith(expect.objectContaining({ sourceOwnerSessionId: 'source', targetSessionId: 'target' }), 'stop', 4, undefined, undefined);
      expect((await target.tools.get('execute_execution_handoff')!({ token, executionId: 'execution-1', expectedStateVersion: 4, action: 'stop' })).isError).toBe(true);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('rejects handoffs for terminal executions before asking for approval', async () => {
    const execution = service();
    execution.status.mockResolvedValue({ id: 'execution-1', state: 'COMPLETED' } as never);
    const { server, tools } = fakeServer();
    const approveHandoff = vi.fn(async () => true);
    const dir = await mkdtemp(join(tmpdir(), 'zcc-handoff-mcp-'));
    try {
      registerExecutionTools(server as never, {
        sessionId: 'source', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true,
        handoffs: createExecutionHandoffStore({ filePath: join(dir, 'handoffs.json') }),
        validateHandoffTarget: () => true, approveHandoff
      });
      const result = await tools.get('request_execution_handoff')!({ targetSessionId: 'target', executionId: 'execution-1', operations: ['execution.control'] });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain('execution is terminal');
      expect(approveHandoff).not.toHaveBeenCalled();
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('grants monitor reads only after approved resume and only to target session', async () => {
    const execution = service();
    const dir = await mkdtemp(join(tmpdir(), 'zcc-handoff-mcp-'));
    try {
      const handoffs = createExecutionHandoffStore({ filePath: join(dir, 'handoffs.json'), token: randomUUID });
      const source = fakeServer();
      registerExecutionTools(source.server as never, {
        sessionId: 'source', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true,
        handoffs, validateHandoffTarget: (_source, target) => target === 'target', approveHandoff: async () => true
      });
      const request = await source.tools.get('request_execution_resume_monitor_handoff')!({ targetSessionId: 'target', executionId: 'execution-1' });
      const { token } = JSON.parse(text(request)) as { token: string };
      const target = fakeServer();
      registerExecutionTools(target.server as never, {
        sessionId: 'target', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true,
        handoffs, validateHandoffTarget: () => true, approveHandoff: async () => true
      });
      const resumed = await target.tools.get('execute_execution_resume_monitor_handoff')!({ token, executionId: 'execution-1', expectedStateVersion: 4, slotId: 'slot-1', message: 'Continue' });
      const monitor = JSON.parse(text(resumed)).monitor.token as string;
      const monitored = await target.tools.get('execution_handoff_status')!({ token: monitor, executionId: 'execution-1' });
      expect(monitored.isError).toBeFalsy();
      expect(JSON.parse(text(monitored))).not.toHaveProperty('deliveries');
      expect(execution.status).toHaveBeenLastCalledWith('source', 'project-1', 'execution-1');
      const other = fakeServer();
      registerExecutionTools(other.server as never, {
        sessionId: 'other', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true,
        handoffs, validateHandoffTarget: () => true, approveHandoff: async () => true
      });
      await expect(other.tools.get('execution_handoff_status')!({ token: monitor, executionId: 'execution-1' })).resolves.toMatchObject({ isError: true });
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('requires a new approved request to mint a replacement monitor window', async () => {
    const execution = service();
    const dir = await mkdtemp(join(tmpdir(), 'zcc-handoff-mcp-'));
    try {
      const approveHandoff = vi.fn(async () => true);
      const { server, tools } = fakeServer();
      registerExecutionTools(server as never, {
        sessionId: 'source', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true,
        handoffs: createExecutionHandoffStore({ filePath: join(dir, 'handoffs.json'), token: randomUUID }),
        validateHandoffTarget: () => true, approveHandoff
      });
      const result = await tools.get('request_execution_monitor_handoff')!({ targetSessionId: 'target', executionId: 'execution-1' });
      expect(result.isError).toBeFalsy();
      expect(JSON.parse(text(result))).toMatchObject({ token: expect.any(String), expiresAt: expect.any(Number) });
      expect(approveHandoff).toHaveBeenCalledTimes(1);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('reads monitor events with defaults and rejects an invalid monitor token', async () => {
    const execution = service();
    const dir = await mkdtemp(join(tmpdir(), 'zcc-handoff-mcp-'));
    try {
      const handoffs = createExecutionHandoffStore({ filePath: join(dir, 'handoffs.json'), token: randomUUID });
      const source = fakeServer();
      registerExecutionTools(source.server as never, {
        sessionId: 'source', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true,
        handoffs, validateHandoffTarget: () => true, approveHandoff: async () => true
      });
      const requested = await source.tools.get('request_execution_monitor_handoff')!({ targetSessionId: 'target', executionId: 'execution-1' });
      const monitor = JSON.parse(text(requested)).token as string;
      const target = fakeServer();
      registerExecutionTools(target.server as never, {
        sessionId: 'target', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true,
        handoffs, validateHandoffTarget: () => true, approveHandoff: async () => true
      });
      const events = await target.tools.get('execution_handoff_events')!({ token: monitor, executionId: 'execution-1' });
      const denied = await target.tools.get('execution_handoff_events')!({ token: 'invalid', executionId: 'execution-1' });
      expect(events.isError).toBeFalsy();
      expect(execution.events).toHaveBeenLastCalledWith('source', 'project-1', 'execution-1', 0, 100);
      expect(denied).toMatchObject({ isError: true });
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
  describe('compact results (AC9)', () => {
    function fifteenUnitRecord() {
      const big = 'x'.repeat(20_000);
      return {
        id: 'execution-1', projectId: 'p', teamId: 't', jobTitle: 'Ship', state: 'RUNNING', stateVersion: 12, attempt: 1, lastEventSequence: 80,
        reportTo: { kind: 'thread', id: 'th', role: 'owner' },
        squadWorktree: { path: '/w', branch: 'b', ownership: 'user', targetKind: 'worktree' },
        deliveries: [{ id: 'd', payload: { text: 'secret response' } }],
        workUnits: Array.from({ length: 15 }, (_, i) => ({
          id: `u${i}`, title: `Unit ${i}`, task: big, dependencies: i ? [`u${i - 1}`] : [], state: i < 10 ? 'COMPLETED' : i === 10 ? 'CLAIMED' : 'PENDING',
          assignedSlotId: `slot-${i}`, turnCount: 3, structuredResult: { big }, checkpoint: { files: [big] }, touched: [{ path: big }]
        })),
        blockers: [
          { id: 'b1', workUnitId: 'u10', slotId: 'slot-10', question: big, options: ['a', 'b'], resolved: false },
          { id: 'b2', workUnitId: 'u3', slotId: 'slot-3', question: 'old', resolved: true }
        ],
        assembledResult: { failures: [{ workUnitId: 'u2', code: 'STALLED' }] }
      };
    }
    function setup(record: unknown) {
      const execution = { ...service(), status: vi.fn(async () => record) };
      const { server, tools } = fakeServer();
      registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });
      return { execution, tools };
    }

    it('defaults MCP execution.status to a bounded compact view of a 15-unit run', async () => {
      const { tools } = setup(fifteenUnitRecord());
      const raw = text(await tools.get('execution.status')!({ executionId: 'execution-1' }));
      expect(Buffer.byteLength(raw, 'utf8')).toBeLessThan(8 * 1024);
      const compact = JSON.parse(raw);
      expect(compact).toMatchObject({ mode: 'compact', id: 'execution-1', state: 'RUNNING', stateVersion: 12, reportTo: { role: 'owner' }, squadWorktree: { path: '/w', ownership: 'user' }, history: { tool: 'execution.history' } });
      expect(compact.units).toHaveLength(15);
      expect(compact.unitCounts).toEqual({ COMPLETED: 10, CLAIMED: 1, PENDING: 4 });
      expect(compact.units[0].state).toBe('CLAIMED');
      expect(compact.blockers).toHaveLength(1);
      expect(compact.blockers[0].question.length).toBeLessThanOrEqual(300);
      expect(compact.failures).toEqual([{ workUnitId: 'u2', code: 'STALLED' }]);
      expect(raw).not.toContain('secret response');
      expect(raw).not.toContain('"task"');
    });

    it('keeps the full record behind mode full and internal service callers unchanged', async () => {
      const { assembledResult: _omit, ...withoutAssembled } = fifteenUnitRecord();
      const { execution, tools } = setup(withoutAssembled);
      const full = JSON.parse(text(await tools.get('execution.status')!({ executionId: 'execution-1', mode: 'full' })));
      expect(full.workUnits[0].task.length).toBe(20_000);
      expect(full).not.toHaveProperty('deliveries');
      expect(full).not.toHaveProperty('mode');
      // The service layer still returns the record itself; only the MCP projection narrows.
      expect(execution.status).toHaveBeenCalledWith('session-1', 'project-1', 'execution-1');
    });

    it('caps units, blockers, and dependencies of a huge run and reports what was omitted', async () => {
      const record = {
        id: 'e', jobTitle: 'J', state: 'RUNNING',
        workUnits: Array.from({ length: 100 }, (_, i) => ({ id: `u${i}`, title: 't', dependencies: Array.from({ length: 15 }, (_, d) => `d${d}`), state: i < 90 ? 'COMPLETED' : 'READY' })),
        blockers: Array.from({ length: 30 }, (_, i) => ({ id: `b${i}`, workUnitId: 'u1', slotId: 's', question: 'q', audience: 'coordinator', options: ['1', '2', '3', '4', '5', '6'], resolved: false }))
      };
      const { tools } = setup(record);
      const compact = JSON.parse(text(await tools.get('execution.status')!({ executionId: 'e' })));
      expect(compact.units).toHaveLength(50);
      expect(compact.unitsOmitted).toBe(50);
      expect(compact.units.slice(0, 10).every((u: { state: string }) => u.state === 'READY')).toBe(true);
      expect(compact.units[0].dependencies).toHaveLength(10);
      expect(compact.units[0].dependenciesOmitted).toBe(5);
      expect(compact.blockers).toHaveLength(20);
      expect(compact.blockersOmitted).toBe(10);
      expect(compact.blockers[0]).toMatchObject({ audience: 'coordinator', options: ['1', '2', '3', '4', '5'] });
    });

    it('tolerates a sparse record and reports a missing run as an error', async () => {
      const sparse = JSON.parse(text(await setup({ id: 'e', jobTitle: 'J', state: 'FAILED', failureReason: 'r'.repeat(5000), finalSummary: 'done', summary: 's', dismissedAt: 5 }).tools.get('execution.status')!({ executionId: 'e' })));
      expect(sparse).toMatchObject({ units: [], blockers: [], unitCounts: {}, dismissedAt: 5, finalSummary: 'done' });
      expect(sparse.failureReason.length).toBeLessThanOrEqual(1000);
      const missing = await setup(undefined).tools.get('execution.status')!({ executionId: 'e' });
      expect(missing.isError).toBe(true);
    });

    it('returns a slot-respond receipt by default and the record in full mode', async () => {
      const { execution, tools } = setup(undefined);
      execution.respond.mockResolvedValue({ ok: true as const, value: { id: 'execution-1', state: 'RUNNING', stateVersion: 7, attempt: 2, workUnits: [{ id: 'u', task: 'x'.repeat(1000) }] } } as never);
      const compact = JSON.parse(text(await tools.get('execution.respond')!({ executionId: 'execution-1', expectedStateVersion: 6, slotId: 's', message: 'go' })));
      expect(compact).toEqual({ mode: 'compact', executionId: 'execution-1', state: 'RUNNING', stateVersion: 7, attempt: 2, sessionLive: true });
      const full = JSON.parse(text(await tools.get('execution.respond')!({ executionId: 'execution-1', expectedStateVersion: 6, slotId: 's', message: 'go', mode: 'full' })));
      expect(full.workUnits).toHaveLength(1);
      execution.respond.mockResolvedValue({ ok: true as const, value: undefined } as never);
      expect(JSON.parse(text(await tools.get('execution.respond')!({ executionId: 'execution-1', expectedStateVersion: 6, slotId: 's', message: 'go' })))).toMatchObject({ mode: 'compact', sessionLive: true });
    });

    it('pages history with a cursor, clips event text, and denies unauthorized or cohort callers', async () => {
      const events = Array.from({ length: 12 }, (_, i) => ({
        sequence: i + 1, summary: 'S'.repeat(2000), detail: 'D'.repeat(2000),
        blocker: { question: 'Q'.repeat(2000), options: ['1', '2', '3', '4', '5', '6'] }, references: Array.from({ length: 8 }, () => ({ label: 'l', uri: 'u' }))
      }));
      const execution = { ...service(), events: vi.fn(async (_s: string, _p: string, _e: string, after: number, limit: number) => ({ events: events.filter((e) => e.sequence > after).slice(0, limit) })) };
      const { server, tools } = fakeServer();
      registerExecutionTools(server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => true });
      const first = JSON.parse(text(await tools.get('execution.history')!({ executionId: 'execution-1', limit: 5 })));
      expect(first.events.map((e: { sequence: number }) => e.sequence)).toEqual([1, 2, 3, 4, 5]);
      expect(first.nextCursor).toBe(5);
      expect(execution.events).toHaveBeenLastCalledWith('session-1', 'project-1', 'execution-1', 0, 6);
      expect(first.events[0].summary.length).toBe(400);
      expect(first.events[0].detail.length).toBe(400);
      expect(first.events[0].blocker.options).toHaveLength(5);
      expect(first.events[0].references).toHaveLength(5);
      const last = JSON.parse(text(await tools.get('execution.history')!({ executionId: 'execution-1', cursor: 10 })));
      expect(last.events.map((e: { sequence: number }) => e.sequence)).toEqual([11, 12]);
      expect(last).not.toHaveProperty('nextCursor');
      const schema = z.object((getExecutionToolDescriptors().find((t) => t.name === 'execution.history')!.schema as z.ZodObject<z.ZodRawShape>).shape);
      expect(schema.safeParse({ executionId: 'e', limit: 26 }).success).toBe(false);
      expect(schema.safeParse({ executionId: 'e', cursor: 3, limit: 25 }).success).toBe(true);

      const unauthorized = fakeServer();
      registerExecutionTools(unauthorized.server as never, { sessionId: 'session-1', projectId: 'project-1', service: execution as never, validateRouteIdentity: () => false });
      expect((await unauthorized.tools.get('execution.history')!({ executionId: 'execution-1' })).isError).toBe(true);
    });
  });
});
