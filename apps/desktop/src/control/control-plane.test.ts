/**
 * Control-plane unit tests — the security-critical surface: token/nonce auth,
 * operator-vs-agent caller classification, the agent-class refusal of every
 * mutating op, and that term.create delegates to the injected (confined)
 * creator rather than trusting the caller's path.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { connect, Server } from 'node:net';
import { mkdtempSync, rmSync, existsSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  authorizeRequest,
  classifyCaller,
  LAUNCH_REQUEST_TIMEOUT_MS,
  requestTimeoutMsForOp,
  dispatchOp,
  startControlPlane,
  controlSocketAddress,
  type ControlPlaneDeps,
  type ControlPlaneHandle
} from './control-plane.js';

const EXPECTED = { token: 'good-token', nonce: 'good-nonce' };

describe('controlSocketAddress', () => {
  it('preserves POSIX socket paths and isolates deterministic Windows pipes by data dir', () => {
    expect(controlSocketAddress('/tmp/one/control.sock', 'darwin')).toBe('/tmp/one/control.sock');
    expect(controlSocketAddress('/tmp/one/control.sock', 'linux')).toBe('/tmp/one/control.sock');
    const pipe = controlSocketAddress('C:\\Users\\one\\.zcc\\control.sock', 'win32');
    expect(pipe.startsWith('\\\\.\\pipe\\zcc-control-')).toBe(true);
    expect(pipe.slice(pipe.lastIndexOf('-') + 1)).toMatch(/^[a-f0-9]{64}$/);
    expect(controlSocketAddress('C:\\Users\\one\\.zcc\\control.sock', 'win32')).toBe(pipe);
    expect(controlSocketAddress('C:\\Users\\two\\.zcc\\control.sock', 'win32')).not.toBe(pipe);
  });
});

describe('classifyCaller', () => {
  it('treats absence of a caller-session marker as operator', () => {
    expect(classifyCaller(undefined)).toBe('operator');
    expect(classifyCaller('')).toBe('operator');
  });
  it('treats any non-empty caller-session id as agent (fail-safe restrict)', () => {
    expect(classifyCaller('sess-123')).toBe('agent');
  });
  it('promotes an app-attested session to orchestrator', () => {
    const isOrch = (id: string) => id === 'orch-1';
    const verify = (id: string, credential: unknown) => id === 'orch-1' && credential === 'bound-token';
    expect(classifyCaller('orch-1', isOrch, 'bound-token', verify)).toBe('orchestrator');
    // Live orchestrator id alone is forgeable and must not promote.
    expect(classifyCaller('orch-1', isOrch)).toBe('agent');
    // A non-attested app session is still a plain agent…
    expect(classifyCaller('sess-2', isOrch)).toBe('agent');
    // …and absence of the marker is still the operator path regardless.
    expect(classifyCaller('', isOrch)).toBe('operator');
  });
  it('promotes a verified product-server credential with no session id', () => {
    const verify = (credential: unknown) => credential === 'product-secret';
    expect(classifyCaller(undefined, undefined, 'product-secret', undefined, verify)).toBe('product-server');
    expect(classifyCaller('', undefined, 'product-secret', undefined, verify)).toBe('product-server');
    // A credential without a session marker never upgrades to a human caller.
    expect(classifyCaller(undefined, undefined, 'nope', undefined, verify)).toBe('agent');
    expect(classifyCaller(undefined, undefined, 'product-secret')).toBe('agent');
    // A session id still wins — an agent cannot steal product-server even with the secret.
    expect(classifyCaller('sess-1', undefined, 'product-secret', undefined, verify)).toBe('agent');
  });
});

describe('authorizeRequest', () => {
  it('rejects a bad/missing token', () => {
    const r = authorizeRequest({ token: 'nope', nonce: 'good-nonce', op: 'status' }, EXPECTED);
    expect(r).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
  });
  it('rejects a stale nonce even with a good token', () => {
    const r = authorizeRequest({ token: 'good-token', nonce: 'old', op: 'status' }, EXPECTED);
    expect(r).toMatchObject({ ok: false, code: 'STALE' });
  });
  it('rejects an unknown op', () => {
    const r = authorizeRequest({ ...EXPECTED, op: 'rm-rf' }, EXPECTED);
    expect(r).toMatchObject({ ok: false, code: 'BAD_OP' });
  });
  it('allows an operator to call a mutating op', () => {
    const r = authorizeRequest({ ...EXPECTED, op: 'term.create' }, EXPECTED);
    expect(r).toMatchObject({ ok: true, op: 'term.create', caller: 'operator' });
  });
  it('allows an agent the read surface', () => {
    const r = authorizeRequest({ ...EXPECTED, op: 'status', callerSessionId: 'sess-1' }, EXPECTED);
    expect(r).toMatchObject({ ok: true, caller: 'agent' });
  });

  // Read-only ops (incl. the new persona.list) are allowed for agent-class callers.
  it.each(['status', 'project.list', 'persona.list', 'team.status', 'agent.list', 'term.list', 'term.get', 'sched.list', 'sched.get', 'sched.runs'])(
    'allows agent-class caller for read op %s',
    (op) => {
      const r = authorizeRequest({ ...EXPECTED, op, callerSessionId: 'sess-1' }, EXPECTED);
      expect(r).toMatchObject({ ok: true, caller: 'agent' });
    }
  );

  // The keystone guarantee: an agent shelling out to `zcc` cannot mutate.
  it.each(['term.create', 'term.close', 'term.close-summary', 'term.reply', 'agent.send', 'sched.runNow', 'sched.setEnabled', 'sched.reload', 'sched.update', 'sched.retry', 'sched.dismiss', 'team.launch', 'team.answer', 'team.stop'])(
    'refuses agent-class caller for mutating op %s',
    (op) => {
      const r = authorizeRequest({ ...EXPECTED, op, callerSessionId: 'sess-1' }, EXPECTED);
      expect(r).toMatchObject({ ok: false, code: 'FORBIDDEN_AGENT' });
    }
  );

  // Orchestrator-class callers: attested by the injected predicate, they get the
  // bounded open/close surface ON TOP of the read surface — but nothing more.
  const isOrch = (id: string) => id === 'orch-1';
  const verify = (id: string, credential: unknown) => id === 'orch-1' && credential === 'bound-token';
  it.each(['term.create', 'term.close', 'term.close-summary'])(
    'allows an app-attested orchestrator the open/close op %s',
    (op) => {
      const r = authorizeRequest(
        { ...EXPECTED, op, callerSessionId: 'orch-1', callerCredential: 'bound-token' },
        EXPECTED,
        isOrch,
        verify
      );
      expect(r).toMatchObject({ ok: true, caller: 'orchestrator' });
    }
  );
  it.each(['status', 'project.list', 'persona.list', 'team.status', 'agent.list', 'term.list', 'term.get', 'sched.list', 'sched.get', 'sched.runs'])(
    'allows an orchestrator the read op %s',
    (op) => {
      const r = authorizeRequest(
        { ...EXPECTED, op, callerSessionId: 'orch-1', callerCredential: 'bound-token' },
        EXPECTED,
        isOrch,
        verify
      );
      expect(r).toMatchObject({ ok: true, caller: 'orchestrator' });
    }
  );
  it.each(['plugin.reload', 'plugin.install', 'plugin.logs', 'plugin.contributions', 'plugin.cli', 'marketplace.list'])(
    'allows an agent-class caller the plugin control op %s',
    (op) => {
      const r = authorizeRequest({ ...EXPECTED, op, callerSessionId: 'sess-1' }, EXPECTED);
      expect(r).toMatchObject({ ok: true, caller: 'agent' });
    }
  );

  it.each(['plugin.reload', 'plugin.install'])(
    'allows an orchestrator the plugin control op %s',
    (op) => {
      const r = authorizeRequest(
        { ...EXPECTED, op, callerSessionId: 'orch-1', callerCredential: 'bound-token' },
        EXPECTED,
        isOrch,
        verify
      );
      expect(r).toMatchObject({ ok: true, caller: 'orchestrator' });
    }
  );
  it.each(['term.reply', 'agent.send', 'sched.runNow', 'sched.setEnabled', 'sched.reload', 'sched.update', 'sched.retry', 'sched.dismiss', 'team.launch', 'team.answer', 'team.stop'])(
    'still refuses an orchestrator the operator-only op %s',
    (op) => {
      const r = authorizeRequest(
        { ...EXPECTED, op, callerSessionId: 'orch-1', callerCredential: 'bound-token' },
        EXPECTED,
        isOrch,
        verify
      );
      expect(r).toMatchObject({ ok: false, code: 'FORBIDDEN_AGENT' });
    }
  );
  it('does not promote a non-attested session even for an open op', () => {
    // Same predicate, different (un-attested) session id → stays agent, refused.
    const r = authorizeRequest({ ...EXPECTED, op: 'term.create', callerSessionId: 'sess-9' }, EXPECTED, isOrch);
    expect(r).toMatchObject({ ok: false, code: 'FORBIDDEN_AGENT' });
    // The message names the agent class, not orchestrator (it was never promoted).
    if (!r.ok) expect(r.message).toContain('agent-class');
  });

  it.each(['term.create', 'term.reply', 'term.close', 'term.list', 'term.get', 'session.status', 'harness.models.invalidate', 'config.cliFinishedRetention.preview'])(
    'allows a verified product-server caller the unattended op %s',
    (op) => {
      const verify = (credential: unknown) => credential === 'product-secret';
      const r = authorizeRequest(
        { ...EXPECTED, op, callerCredential: 'product-secret' },
        EXPECTED,
        undefined,
        undefined,
        verify
      );
      expect(r).toMatchObject({ ok: true, caller: 'product-server' });
    }
  );

  it.each(['team.launch', 'agent.send', 'sched.runNow'])(
    'refuses a product-server caller the out-of-surface op %s',
    (op) => {
      const verify = (credential: unknown) => credential === 'product-secret';
      const r = authorizeRequest(
        { ...EXPECTED, op, callerCredential: 'product-secret' },
        EXPECTED,
        undefined,
        undefined,
        verify
      );
      expect(r).toMatchObject({ ok: false, code: 'FORBIDDEN_AGENT' });
    }
  );
});

function makeDeps(over: Partial<ControlPlaneDeps> = {}): ControlPlaneDeps {
  return {
    listProjects: () => [{ id: 'p1', name: 'Proj', path: '/tmp/p1' }],
    listTerminals: () => [],
    createTerminal: vi.fn(() => ({ ok: true as const, value: { id: 's1' } as any })),
    closeTerminal: () => true,
    summarizeAndCloseTerminals: async () => ({ closed: 1, summarized: 1, entryId: 'e1' }),
    replyTerminal: () => true,
    getAgentStatus: () => 'idle',
    isLiveSession: () => true,
    listAgents: () => [],
    listPersonas: () => [{ id: 'builtin:reviewer', name: 'Code Reviewer', baseProfile: 'claude' }],
    listTeams: () => [{ id: 'builtin:review-squad', name: 'Review Squad', slotCount: 3 }],
    sendToAgent: () => ({ ok: true, delivered: true, handle: 'r', id: 'm1' }),
    listSchedules: () => [],
    runScheduleNow: () => ({ ok: true, value: {} as any }),
    setScheduleEnabled: () => ({ ok: true, value: {} as any }),
    teamOps: {
      launch: vi.fn(async () => ({ ok: true as const, value: { kind: 'job' as const, id: 'ex-1' } })),
      status: vi.fn(async (id: string) => ({ ok: true as const, value: { kind: 'job' as const, id, state: 'RUNNING' } })),
      answer: vi.fn(async (input) => ({ ok: true as const, value: { kind: 'job' as const, id: input.id, state: 'RUNNING' } })),
      stop: vi.fn(async (id: string) => ({ ok: true as const, value: { kind: 'job' as const, id, state: 'STOPPED' } }))
    },
    ...over
  };
}

describe('thread peer control authority', () => {
  const input = { to: 'cli-1', projectId: 'p1', fromSessionId: 'thread-1', fromHandle: 'builder', message: 'review this', generation: 0 };
  it('recognizes peer operations and authenticates the product server', () => {
    for (const op of ['agent.list', 'agent.peer.send']) {
      expect(authorizeRequest({ ...EXPECTED, op, callerCredential: 'server-only' }, EXPECTED, undefined, undefined,
        credential => credential === 'server-only')).toMatchObject({ ok: true, caller: 'product-server' });
    }
    expect(authorizeRequest({ ...EXPECTED, op: 'agent.peer.send', callerSessionId: 'agent-1' }, EXPECTED))
      .toMatchObject({ ok: false, code: 'FORBIDDEN_AGENT' });
  });
  it('requires product-server authority even when dispatched directly', async () => {
    const sendPeerMessage = vi.fn(() => ({ ok: true as const, id: 'm1', delivered: false }));
    for (const caller of ['operator', 'agent', 'orchestrator'] as const) {
      expect(await dispatchOp('agent.peer.send', input, makeDeps({ sendPeerMessage }), { class: caller })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    }
    expect(sendPeerMessage).not.toHaveBeenCalled();
    expect(await dispatchOp('agent.peer.send', input, makeDeps(), { class: 'product-server' })).toMatchObject({ ok: false });
  });
  it('validates bounded input and reports successful and refused deliveries', async () => {
    const sendPeerMessage = vi.fn(() => ({ ok: true as const, id: 'm1', delivered: false }));
    const deps = makeDeps({ sendPeerMessage });
    for (const invalid of [{}, { ...input, to: 'x'.repeat(201) }, { ...input, message: 'x'.repeat(16_001) }, { ...input, fromSessionId: 123 }]) {
      expect(await dispatchOp('agent.peer.send', invalid, deps, { class: 'product-server' })).toMatchObject({ ok: false, code: 'BAD_ARGS' });
    }
    expect(await dispatchOp('agent.peer.send', input, deps, { class: 'product-server' })).toEqual({ ok: true, value: { id: 'm1', delivered: false } });
    expect(sendPeerMessage).toHaveBeenCalledWith(input);
    expect(await dispatchOp('agent.peer.send', input, makeDeps({ sendPeerMessage: () => ({ ok: false, error: 'gone' }) }), { class: 'product-server' }))
      .toEqual({ ok: false, code: 'SEND_FAILED', message: 'gone' });
  });
});

describe('dispatchOp', () => {
  it('returns the authoritative team, agent and schedule inventories', async () => {
    const agents = [{ sessionId: 's1', projectId: 'p1', handle: 'reviewer', cwd: '/tmp/p1', role: 'qa' }];
    const schedules = [{ id: 'scheduled-job' }] as ReturnType<ControlPlaneDeps['listSchedules']>;
    const deps = makeDeps({ listAgents: () => agents, getAgentStatus: () => 'working', listSchedules: () => schedules });
    await expect(dispatchOp('team.list', {}, deps)).resolves.toEqual({ ok: true, value: deps.listTeams() });
    await expect(dispatchOp('agent.list', {}, deps)).resolves.toEqual({ ok: true, value: [{ ...agents[0], state: 'working' }] });
    await expect(dispatchOp('sched.list', {}, deps)).resolves.toEqual({ ok: true, value: schedules });
  });

  it('term.create delegates to the injected (confined) creator, never trusting cwd directly', async () => {
    const createTerminal = vi.fn(() => ({ ok: true as const, value: { id: 's9' } as any }));
    const deps = makeDeps({ createTerminal });
    const r = await dispatchOp(
      'term.create',
      { projectId: 'p1', profile: 'claude', cwd: '/etc', prompt: 'hi' },
      deps
    );
    expect(r.ok).toBe(true);
    // The op forwards the raw request to the confined creator — the creator (in
    // main) decides whether /etc is within the project, not the control plane.
    expect(createTerminal).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'p1', profile: 'claude', cwd: '/etc', prompt: 'hi' }),
      { class: 'operator' }
    );
  });

  it('term.create forwards resumeSessionId untouched and rejects a non-string one', async () => {
    const createTerminal = vi.fn(() => ({ ok: true as const, value: { id: 's9' } as any }));
    const deps = makeDeps({ createTerminal });
    await dispatchOp('term.create', { projectId: 'p1', profile: 'codex', resumeSessionId: 'abc' }, deps);
    expect(createTerminal).toHaveBeenLastCalledWith(expect.objectContaining({ resumeSessionId: 'abc' }), { class: 'operator' });
    await dispatchOp('term.create', { projectId: 'p1', profile: 'codex' }, deps);
    expect(createTerminal.mock.calls.at(-1)![0]).not.toHaveProperty('resumeSessionId');
    createTerminal.mockClear();
    for (const resumeSessionId of [42, null, {}, ['x']]) {
      await expect(dispatchOp('term.create', { projectId: 'p1', profile: 'codex', resumeSessionId }, deps))
        .resolves.toMatchObject({ ok: false, code: 'BAD_ARGS' });
    }
    expect(createTerminal).not.toHaveBeenCalled();
  });

  it('term.create rejects missing required args before touching the creator', async () => {
    const createTerminal = vi.fn();
    const deps = makeDeps({ createTerminal: createTerminal as any });
    const r = await dispatchOp('term.create', { profile: 'claude' }, deps);
    expect(r).toMatchObject({ ok: false, code: 'BAD_ARGS' });
    expect(createTerminal).not.toHaveBeenCalled();
  });

  it('status summarizes projects, agents (with live state), enabled schedules', async () => {
    const deps = makeDeps({
      listAgents: () => [
        { sessionId: 's1', projectId: 'p1', handle: 'reviewer', cwd: '/tmp/p1', role: 'qa' }
      ],
      getAgentStatus: () => 'working',
      listSchedules: () =>
        [
          { id: 'sch1', name: 'nightly', enabled: true, schedule: { every: '24h' } } as any,
          { id: 'sch2', name: 'off', enabled: false, schedule: { every: '1h' } } as any
        ]
    });
    const r = await dispatchOp('status', {}, deps);
    expect(r.ok).toBe(true);
    const v = (r as any).value;
    expect(v.projects).toBe(1);
    expect(v.agents).toEqual([
      { handle: 'reviewer', sessionId: 's1', projectId: 'p1', role: 'qa', state: 'working' }
    ]);
    expect(v.enabledSchedules).toEqual([
      { id: 'sch1', name: 'nightly', every: '24h', cadence: 'every 1d' }
    ]);
  });

  it('persona.list returns the injected persona summaries', async () => {
    const deps = makeDeps({
      listPersonas: () => [
        { id: 'builtin:reviewer', name: 'Code Reviewer', baseProfile: 'claude', model: 'opus' },
        { id: 'builtin:qa-engineer', name: 'QA Engineer', baseProfile: 'claude' }
      ]
    });
    const r = await dispatchOp('persona.list', {}, deps);
    expect(r.ok).toBe(true);
    expect((r as any).value).toEqual([
      { id: 'builtin:reviewer', name: 'Code Reviewer', baseProfile: 'claude', model: 'opus' },
      { id: 'builtin:qa-engineer', name: 'QA Engineer', baseProfile: 'claude' }
    ]);
  });

  it('plugin.contributions dispatches to the live plugin host', async () => {
    const cliContributions = vi.fn(async () => [
      { pluginId: 'tasks', name: 'tasks', summary: 'Plan and track work' }
    ]);
    const deps = makeDeps({ pluginHost: { cliContributions } as any });
    const r = await dispatchOp('plugin.contributions', {}, deps);
    expect(r).toMatchObject({
      ok: true,
      value: [{ pluginId: 'tasks', name: 'tasks', summary: 'Plan and track work' }]
    });
    expect(cliContributions).toHaveBeenCalledOnce();
  });

  it('plugin.cli dispatches argv and bounded context to the live plugin host', async () => {
    const runCliCommand = vi.fn(async () => ({ exitCode: 0, stdout: 'TASK-1 added\n' }));
    const deps = makeDeps({ pluginHost: { runCliCommand } as any });
    const r = await dispatchOp(
      'plugin.cli',
      {
        id: 'tasks',
        argv: ['tasks', 'add', 'write report'],
        projectId: 'p1',
        threadId: 'thr-1',
        cwd: '/tmp/p1'
      },
      deps
    );
    expect(r).toMatchObject({ ok: true, value: { exitCode: 0, stdout: 'TASK-1 added\n' } });
    expect(runCliCommand).toHaveBeenCalledWith('tasks', ['tasks', 'add', 'write report'], {
      projectId: 'p1',
      threadId: 'thr-1',
      cwd: '/tmp/p1'
    });
  });

  it('routes dev CLI discovery and execution to the SDK-equipped product server', async () => {
    const cliContributions = vi.fn(async () => ({ cliCommands: [{ pluginId: 'fixture', name: 'fixture' }] }));
    const runCliCommand = vi.fn(async () => ({ exitCode: 0, stdout: 'SDK works' }));
    const fallback = { cliContributions: vi.fn(), runCliCommand: vi.fn() };
    const deps = makeDeps({ pluginCommands: { cliContributions, runCliCommand }, pluginHost: fallback as any });
    expect(await dispatchOp('plugin.contributions', {}, deps)).toMatchObject({ ok: true, value: { cliCommands: expect.any(Array) } });
    expect(await dispatchOp('plugin.cli', { id: 'fixture', argv: ['run'], threadId: 't', cwd: '/project' }, deps)).toMatchObject({ ok: true, value: { exitCode: 0 } });
    expect(runCliCommand).toHaveBeenCalledWith('fixture', ['run'], { threadId: 't', cwd: '/project' });
    expect(fallback.cliContributions).not.toHaveBeenCalled();
    expect(fallback.runCliCommand).not.toHaveBeenCalled();
  });

  it('retains process-local CLI fallback when no SDK host is attached', async () => {
    const cliContributions = vi.fn(async () => [{ pluginId: 'fixture', name: 'fixture' }]);
    const runCliCommand = vi.fn(async () => ({ exitCode: 0, stdout: 'fallback works' }));
    const applyAllUpdates = vi.fn(async () => ({ updated: ['fixture'], failed: [] }));
    const lifecycle = Object.fromEntries(['enable', 'disable', 'remove', 'reload', 'applyUpdate'].map(name => [name, vi.fn(async () => ({ id: 'fixture' }))]));
    vi.doMock('@zana-ai/zcc-server/plugins/plugin-service', () => ({
      defaultPluginDataDir: () => '/isolated-plugin-fixture',
      defaultBundledRoot: () => '/isolated-bundled-fixture',
      createPluginService: () => ({ cliContributions, runCliCommand, applyAllUpdates, ...lifecycle })
    }));
    try {
      const deps = makeDeps();
      expect(await dispatchOp('plugin.contributions', {}, deps)).toEqual({ ok: true, value: [{ pluginId: 'fixture', name: 'fixture' }] });
      expect(await dispatchOp('plugin.cli', { id: 'fixture', argv: ['run'], threadId: 't' }, deps)).toEqual({ ok: true, value: { exitCode: 0, stdout: 'fallback works' } });
      expect(runCliCommand).toHaveBeenCalledWith('fixture', ['run'], { threadId: 't' });
      expect(await dispatchOp('plugin.update', { all: true }, deps)).toEqual({ ok: true, value: { updated: ['fixture'], failed: [] } });
      expect(applyAllUpdates).toHaveBeenCalledOnce();
      for (const action of ['enable', 'disable', 'remove', 'reload', 'update']) {
        expect(await dispatchOp(`plugin.${action}`, { id: 'fixture' }, deps)).toMatchObject({ ok: true });
        expect(lifecycle[action === 'update' ? 'applyUpdate' : action]).toHaveBeenCalledWith('fixture');
      }
    } finally { vi.doUnmock('@zana-ai/zcc-server/plugins/plugin-service'); }
  });

  it('wires live app config into the fallback plugin service and passes policy errors through verbatim', async () => {
    vi.resetModules();
    let captured: (() => { pluginFolderInstallEnabled?: boolean }) | undefined;
    const message = 'Installing a plugin from a local folder is disabled by policy. Enable "Install plugins from a local folder" in Settings > Experimental to install from a folder.';
    vi.doMock('@zana-ai/zcc-server/plugins/plugin-service', () => ({
      defaultPluginDataDir: () => '/isolated-plugin-fixture',
      defaultBundledRoot: () => '/isolated-bundled-fixture',
      createPluginService: (opts: { getAppConfig?: () => { pluginFolderInstallEnabled?: boolean } }) => {
        captured = opts.getAppConfig;
        return {
          install: async () => { if (!captured?.().pluginFolderInstallEnabled) throw new Error(message); return { id: 'fixture' }; },
          addMarketplace: async () => ({})
        };
      }
    }));
    try {
      const mod = await import('./control-plane.js');
      const config = { pluginFolderInstallEnabled: false };
      const deps = makeDeps({ getAppConfig: () => config });
      expect(await mod.dispatchOp('plugin.install', { source: 'path:/x' }, deps)).toEqual({ ok: false, code: 'PLUGIN_ERROR', message });
      config.pluginFolderInstallEnabled = true;
      expect(await mod.dispatchOp('plugin.install', { source: 'path:/x' }, deps)).toEqual({ ok: true, value: { id: 'fixture' } });
      expect(captured).toBeTypeOf('function');
    } finally { vi.doUnmock('@zana-ai/zcc-server/plugins/plugin-service'); vi.resetModules(); }
  });

  it('defaults the fallback plugin service to a closed policy when no app config reader is supplied', async () => {
    vi.resetModules();
    let captured: (() => { pluginFolderInstallEnabled?: boolean }) | undefined;
    vi.doMock('@zana-ai/zcc-server/plugins/plugin-service', () => ({
      defaultPluginDataDir: () => '/isolated-plugin-fixture',
      defaultBundledRoot: () => '/isolated-bundled-fixture',
      createPluginService: (opts: { getAppConfig?: () => { pluginFolderInstallEnabled?: boolean } }) => {
        captured = opts.getAppConfig;
        return { install: async () => ({ id: 'fixture' }) };
      }
    }));
    try {
      const mod = await import('./control-plane.js');
      expect(await mod.dispatchOp('plugin.install', { source: 'path:/x' }, makeDeps())).toMatchObject({ ok: true });
      expect(captured?.()).toEqual({});
    } finally { vi.doUnmock('@zana-ai/zcc-server/plugins/plugin-service'); vi.resetModules(); }
  });

  it('returns SDK command errors without falling back to a different plugin runtime', async () => {
    const fail = vi.fn(async () => { throw new Error('product server disconnected'); });
    const fallback = { cliContributions: vi.fn(), runCliCommand: vi.fn() };
    const deps = makeDeps({ pluginCommands: { cliContributions: fail, runCliCommand: fail }, pluginHost: fallback as any });
    for (const [op, args] of [['plugin.contributions', {}], ['plugin.cli', { id: 'fixture' }]] as const) {
      expect(await dispatchOp(op, args, deps)).toMatchObject({ ok: false, code: 'PLUGIN_ERROR', message: 'product server disconnected' });
    }
    expect(fallback.cliContributions).not.toHaveBeenCalled();
    expect(fallback.runCliCommand).not.toHaveBeenCalled();
  });

  it.each(['enable', 'disable', 'remove', 'reload', 'update'] as const)('routes dev plugin.%s to the authoritative runtime, preserving local-host mode', async action => {
    const authoritative = vi.fn(async () => ({ id: 'fixture', enabled: false }));
    const local = vi.fn(async () => ({ id: 'local' }));
    const commands = { cliContributions: vi.fn(), runCliCommand: vi.fn(), [action]: authoritative };
    const deps = makeDeps({ pluginCommands: commands, pluginHost: { [action]: local } as any });
    expect(await dispatchOp(`plugin.${action}`, { id: 'fixture' }, deps)).toMatchObject({ ok: true });
    expect(authoritative).toHaveBeenCalledWith('fixture');
    expect(local).not.toHaveBeenCalled();
    expect(await dispatchOp(`plugin.${action}`, { id: 'fixture' }, makeDeps({ pluginHost: { [action]: local } as any }))).toMatchObject({ ok: true });
    expect(local).toHaveBeenCalledWith('fixture');
    expect(await dispatchOp(`plugin.${action}`, { id: 'fixture' }, makeDeps({ pluginCommands: { cliContributions: vi.fn(), runCliCommand: vi.fn() }, pluginHost: { [action]: local } as any }))).toMatchObject({ ok: true });
    expect(local).toHaveBeenCalledTimes(2);
    expect(await dispatchOp(`plugin.${action}`, {}, deps)).toMatchObject({ ok: false, code: 'BAD_ARGS' });
    expect(authoritative).toHaveBeenCalledTimes(1);
  });

  it('routes dev bulk updates to the authoritative runtime and preserves failed results', async () => {
    const value = { updated: [], failed: [{ id: 'fixture', message: 'offline' }] };
    const updateAll = vi.fn(async () => value);
    const local = vi.fn();
    const deps = makeDeps({ pluginCommands: { cliContributions: vi.fn(), runCliCommand: vi.fn(), updateAll }, pluginHost: { updateAll: local } as any });
    expect(await dispatchOp('plugin.update', { all: true }, deps)).toEqual({ ok: true, value });
    expect(local).not.toHaveBeenCalled();
    expect(await dispatchOp('plugin.update', { all: true, id: 'fixture' }, deps)).toMatchObject({ ok: false, code: 'BAD_ARGS' });
    expect(updateAll).toHaveBeenCalledTimes(1);
  });

  it.each(['enable', 'disable', 'remove', 'reload', 'update', 'updateAll'] as const)('never retries failed authoritative %s against another runtime', async action => {
    const fail = vi.fn(async () => { throw new Error('authoritative server unavailable'); });
    const local = vi.fn();
    const deps = makeDeps({ pluginCommands: { cliContributions: vi.fn(), runCliCommand: vi.fn(), [action]: fail }, pluginHost: { [action]: local } as any });
    expect(await dispatchOp(action === 'updateAll' ? 'plugin.update' : `plugin.${action}`, action === 'updateAll' ? { all: true } : { id: 'fixture' }, deps)).toMatchObject({
      ok: false, code: 'PLUGIN_ERROR', message: 'authoritative server unavailable'
    });
    expect(fail).toHaveBeenCalledOnce();
    expect(local).not.toHaveBeenCalled();
  });

  it('term.close returns NOT_FOUND for an unknown session', async () => {
    const deps = makeDeps({ closeTerminal: () => false });
    const r = await dispatchOp('term.close', { sessionId: 'ghost' }, deps);
    expect(r).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  });

  it('term.get returns a live session even when the project-scoped list is empty', async () => {
    const session = { id: 's-live', projectId: 'p1', profile: 'claude' };
    const deps = makeDeps({
      listTerminals: () => [],
      getSession: (id) => (id === 's-live' ? session as any : null)
    });
    await expect(dispatchOp('term.get', { sessionId: 's-live' }, deps)).resolves.toMatchObject({
      ok: true,
      value: session
    });
    await expect(dispatchOp('term.get', { sessionId: 'ghost' }, deps)).resolves.toMatchObject({
      ok: false,
      code: 'NOT_FOUND'
    });
    await expect(dispatchOp('term.get', {}, deps)).resolves.toMatchObject({ ok: false, code: 'BAD_ARGS' });
  });

  it('term.get returns a recently exited session from getSession', async () => {
    const session = { id: 's-exited', projectId: 'p1', profile: 'claude', status: 'exited' };
    const deps = makeDeps({
      listTerminals: () => [],
      getSession: (id) => (id === 's-exited' ? session as any : null)
    });
    await expect(dispatchOp('term.get', { sessionId: 's-exited' }, deps)).resolves.toMatchObject({
      ok: true,
      value: session
    });
  });

  it('term.close succeeds when the host reports a remembered exited session', async () => {
    const closeTerminal = vi.fn((id: string) => id === 's-exited');
    const deps = makeDeps({ closeTerminal });
    await expect(dispatchOp('term.close', { sessionId: 's-exited' }, deps)).resolves.toMatchObject({
      ok: true,
      value: true
    });
    expect(closeTerminal).toHaveBeenCalledWith('s-exited');
  });

  it('term.close-summary requires projectId and at least one sessionId', async () => {
    const deps = makeDeps();
    expect(await dispatchOp('term.close-summary', { sessionIds: ['s1'] }, deps)).toMatchObject({
      ok: false,
      code: 'BAD_ARGS'
    });
    expect(await dispatchOp('term.close-summary', { projectId: 'p1' }, deps)).toMatchObject({
      ok: false,
      code: 'BAD_ARGS'
    });
  });

  it('term.close-summary delegates to summarizeAndCloseTerminals (summarize defaults true)', async () => {
    const summarizeAndCloseTerminals = vi.fn(async () => ({ closed: 2, summarized: 2, entryId: 'e1' }));
    const deps = makeDeps({ summarizeAndCloseTerminals });
    const r = await dispatchOp(
      'term.close-summary',
      { projectId: 'p1', sessionIds: ['s1', 's2'] },
      deps
    );
    expect(r).toMatchObject({ ok: true, value: { closed: 2, summarized: 2, entryId: 'e1' } });
    expect(summarizeAndCloseTerminals).toHaveBeenCalledWith('p1', ['s1', 's2'], true);
  });

  it('term.close-summary honors summarize:false (close without summarizing)', async () => {
    const summarizeAndCloseTerminals = vi.fn(async () => ({ closed: 1, summarized: 0 }));
    const deps = makeDeps({ summarizeAndCloseTerminals });
    await dispatchOp(
      'term.close-summary',
      { projectId: 'p1', sessionIds: ['s1'], summarize: false },
      deps
    );
    expect(summarizeAndCloseTerminals).toHaveBeenCalledWith('p1', ['s1'], false);
  });

  it('term.close-summary returns NOT_FOUND when nothing matched', async () => {
    const deps = makeDeps({
      summarizeAndCloseTerminals: async () => ({ closed: 0, summarized: 0 })
    });
    const r = await dispatchOp('term.close-summary', { projectId: 'p1', sessionIds: ['ghost'] }, deps);
    expect(r).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  });

  it('term.reply returns NOT_FOUND when the pty rejects the write', async () => {
    const deps = makeDeps({ replyTerminal: () => false });
    const r = await dispatchOp('term.reply', { sessionId: 'ghost', text: 'hi' }, deps);
    expect(r).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  });

  it('term.reply surfaces an admission refusal with its code instead of NOT_FOUND', async () => {
    const deps = makeDeps({ replyTerminal: async () => ({ refused: { code: 'DISPATCH_REJECTED', message: 'blocked by policy' } }) });
    const r = await dispatchOp('term.reply', { sessionId: 's', text: 'hi' }, deps);
    expect(r).toEqual({ ok: false, code: 'DISPATCH_REJECTED', message: 'blocked by policy' });
  });

  it('term.reply accepts an async delivery', async () => {
    const deps = makeDeps({ replyTerminal: async () => true });
    expect(await dispatchOp('term.reply', { sessionId: 's', text: 'hi' }, deps)).toEqual({ ok: true, value: true });
  });

  it('term.reply hands the attested caller class to the delivery dep', async () => {
    const replyTerminal = vi.fn(async () => true);
    await dispatchOp('term.reply', { sessionId: 's', text: 'hi' }, makeDeps({ replyTerminal }));
    expect(replyTerminal).toHaveBeenCalledWith('s', 'hi', 'operator');
  });

  it('term.create rejects an unknown profile before touching the creator', async () => {
    const createTerminal = vi.fn(() => ({ ok: true as const, value: { id: 's' } as any }));
    const deps = makeDeps({ createTerminal });
    const r = await dispatchOp('term.create', { projectId: 'p1', profile: 'bogus' }, deps);
    expect(r).toMatchObject({ ok: false, code: 'BAD_ARGS' });
    expect(createTerminal).not.toHaveBeenCalled();
  });

  it('term.create clamps NaN/0/negative cols+rows to sane fallbacks', async () => {
    const createTerminal = vi.fn(() => ({ ok: true as const, value: { id: 's' } as any }));
    const deps = makeDeps({ createTerminal });
    await dispatchOp(
      'term.create',
      { projectId: 'p1', profile: 'shell', cols: Number.NaN, rows: -5 },
      deps
    );
    expect(createTerminal).toHaveBeenCalledWith(
      expect.objectContaining({ cols: 80, rows: 24 }),
      { class: 'operator' }
    );
  });

  it('caps oversized prompt / reply / message fields', async () => {
    const deps = makeDeps();
    const bigPrompt = 'x'.repeat(32_001);
    expect(await dispatchOp('term.create', { projectId: 'p1', profile: 'claude', prompt: bigPrompt }, deps))
      .toMatchObject({ ok: false, code: 'BAD_ARGS' });
    const bigText = 'x'.repeat(16_001);
    expect(await dispatchOp('term.reply', { sessionId: 's1', text: bigText }, deps))
      .toMatchObject({ ok: false, code: 'BAD_ARGS' });
    expect(await dispatchOp('agent.send', { to: 'r', message: bigText }, deps))
      .toMatchObject({ ok: false, code: 'BAD_ARGS' });
  });

  it('agent.send maps a failed resolve to SEND_FAILED', async () => {
    const deps = makeDeps({ sendToAgent: () => ({ ok: false, error: 'no peer' }) });
    const r = await dispatchOp('agent.send', { to: 'ghost', message: 'hi' }, deps);
    expect(r).toMatchObject({ ok: false, code: 'SEND_FAILED', message: 'no peer' });
  });

  it('routes bounded team operations to main-owned Team services', async () => {
    const deps = makeDeps();
    await expect(dispatchOp('team.launch', {
      teamId: 't1', projectId: 'p1', goal: 'ship', mode: 'structured'
    }, deps)).resolves.toMatchObject({ ok: true, value: { id: 'ex-1' } });
    await expect(dispatchOp('team.status', { id: 'ex-1' }, deps)).resolves.toMatchObject({ ok: true });
    await expect(dispatchOp('team.answer', {
      id: 'ex-1', message: 'yes', expectedStateVersion: 2
    }, deps)).resolves.toMatchObject({ ok: true });
    await expect(dispatchOp('team.stop', {
      id: 'ex-1', expectedStateVersion: 3
    }, deps)).resolves.toMatchObject({ ok: true });
    expect(deps.teamOps?.answer).toHaveBeenCalledWith({ id: 'ex-1', message: 'yes', expectedStateVersion: 2 });
    expect(deps.teamOps?.stop).toHaveBeenCalledWith('ex-1', 3);
    await expect(dispatchOp('team.stop', { id: 'ex-1', force: true }, deps)).resolves.toMatchObject({ ok: true });
    expect(deps.teamOps?.stop).toHaveBeenLastCalledWith('ex-1', undefined, undefined, { force: true });
    await expect(dispatchOp('team.stop', { id: 'ex-1', force: 'yes' }, deps)).resolves.toMatchObject({ ok: false, code: 'BAD_ARGS' });
  });
  it('forwards trusted operator preview/options/token and denies agent preview', async () => {
    const deps = makeDeps();
    const preview = vi.fn(async () => ({ ok: true as const, value: { previewToken: 'opaque' } } as never));
    deps.teamOps!.preview = preview;
    const input = { teamId: 't1', projectId: 'p1', goal: 'ship', mode: 'freeform', push: false, checks: [], target: { kind: 'project-root' }, previewToken: 'opaque' };
    expect(await dispatchOp('team.preview', input, deps)).toMatchObject({ ok: true });
    expect(preview).toHaveBeenCalledWith(input);
    expect(await dispatchOp('team.launch', input, deps)).toMatchObject({ ok: true });
    expect(deps.teamOps!.launch).toHaveBeenCalledWith(input);
    expect(authorizeRequest({ ...EXPECTED, op: 'team.preview', callerSessionId: 'agent' }, EXPECTED)).toMatchObject({ ok: false, code: 'FORBIDDEN_AGENT' });
    expect(preview).toHaveBeenCalledTimes(1);
  });

  it('rejects a non-string planText instead of dropping it', async () => {
    const deps = makeDeps();
    for (const op of ['team.preview', 'team.launch'] as const) {
      expect(await dispatchOp(op, { teamId: 't1', projectId: 'p1', goal: 'ship', mode: 'structured', planText: 5 }, deps))
        .toMatchObject({ ok: false, code: 'BAD_ARGS' });
    }
  });

  it('forwards planText to preview and launch and rejects an over-cap one', async () => {
    const deps = makeDeps();
    const preview = vi.fn(async () => ({ ok: true as const, value: { previewToken: 'opaque' } } as never));
    deps.teamOps!.preview = preview;
    const input = { teamId: 't1', projectId: 'p1', goal: 'ship', planText: 'plan body', mode: 'structured' };
    expect(await dispatchOp('team.preview', input, deps)).toMatchObject({ ok: true });
    expect(preview).toHaveBeenCalledWith(input);
    expect(await dispatchOp('team.launch', input, deps)).toMatchObject({ ok: true });
    expect(deps.teamOps!.launch).toHaveBeenCalledWith(input);
    await expect(dispatchOp('team.launch', { ...input, planText: 'x'.repeat(64_001) }, deps)).resolves.toMatchObject({ ok: false, code: 'BAD_ARGS' });
    expect(deps.teamOps!.launch).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed team operations before invoking Team services', async () => {
    const deps = makeDeps();
    await expect(dispatchOp('team.launch', {
      teamId: 't1', projectId: 'p1', goal: 'x'.repeat(4_001), mode: 'structured'
    }, deps)).resolves.toMatchObject({ ok: false, code: 'BAD_ARGS' });
    await expect(dispatchOp('team.answer', {
      id: 'ex-1', message: 'yes', expectedStateVersion: -1
    }, deps)).resolves.toMatchObject({ ok: false, code: 'BAD_ARGS' });
    expect(deps.teamOps?.launch).not.toHaveBeenCalled();
    expect(deps.teamOps?.answer).not.toHaveBeenCalled();
  });
});

describe('token/nonce auth is constant-time but still correct', () => {
  it('accepts the exact token+nonce and rejects near-misses without throwing', () => {
    const exp = { token: 'a'.repeat(64), nonce: 'b'.repeat(32) };
    expect(authorizeRequest({ ...exp, op: 'status' }, exp).ok).toBe(true);
    // One byte off → rejected.
    expect(
      authorizeRequest({ token: 'a'.repeat(63) + 'c', nonce: exp.nonce, op: 'status' }, exp)
    ).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
    // Wrong length → rejected (the hash-then-compare path must not throw).
    expect(
      authorizeRequest({ token: 'short', nonce: exp.nonce, op: 'status' }, exp)
    ).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
  });
});

// Integration: a real UDS server, driven by a raw socket, so we exercise the
// NDJSON framing + auth round-trip the unit tests above can't reach.
describe('startControlPlane (real socket)', () => {
  const dirs: string[] = [];
  let handle: ControlPlaneHandle | null = null;

  afterEach(async () => {
    if (handle) {
      await handle.close();
      handle = null;
    }
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  async function boot(over: Partial<ControlPlaneDeps> = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-ctl-'));
    dirs.push(dir);
    const socketPath = join(dir, 'control.sock');
    const tokenPath = join(dir, 'control.token');
    handle = await startControlPlane({ socketPath, tokenPath, ...makeDeps(over) });
    return { socketPath, tokenPath, dir };
  }

  /** Send `payload` bytes (possibly in chunks) and resolve the parsed response. */
  function rawRequest(socketPath: string, chunks: string[]): Promise<any> {
    return new Promise((resolve, reject) => {
      const sock = connect(socketPath);
      let buf = '';
      sock.on('connect', () => {
        // Write each chunk on a separate tick so the server sees multiple `data`
        // events — exercises the multi-chunk framing path.
        let i = 0;
        const pump = () => {
          if (i < chunks.length) {
            sock.write(chunks[i++]);
            setTimeout(pump, 5);
          } else {
            // Half-close after the last chunk so a payload WITHOUT a trailing
            // newline still reaches the server's `end`-path framing.
            sock.end();
          }
        };
        pump();
      });
      sock.on('data', (c) => {
        buf += c.toString('utf8');
      });
      sock.on('end', () => {
        try {
          resolve(JSON.parse(buf.trim()));
        } catch (e) {
          reject(e);
        }
      });
      sock.on('error', reject);
    });
  }

  it('writes a 0600 token file with token+nonce+socket and serves a status request', async () => {
    const { socketPath, tokenPath } = await boot();
    expect(existsSync(tokenPath)).toBe(true);
    // 0600 perms (low 9 bits == owner rw only).
    expect(statSync(tokenPath).mode & 0o777).toBe(0o600);
    const tok = JSON.parse(readFileSync(tokenPath, 'utf8'));
    const resp = await rawRequest(socketPath, [
      JSON.stringify({ token: tok.token, nonce: tok.nonce, op: 'status' }) + '\n'
    ]);
    expect(resp).toMatchObject({ ok: true });
    expect(resp.value.projects).toBe(1);
  });

  it('publishes and listens on the Windows pipe, authorizes requests, and cleans up the token', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const originalListen = Server.prototype.listen;
    let pipe: string | undefined;
    const dir = mkdtempSync(join(tmpdir(), 'zcc-ctl-pipe-'));
    dirs.push(dir);
    const localSocket = join(dir, 'test.sock');
    // Exercise Windows endpoint/lifecycle behavior while transporting bytes
    // over a real local Unix socket on this unit-test host.
    const listen = vi.spyOn(Server.prototype, 'listen').mockImplementation(function(this: Server, ...args: any[]) {
      pipe = args[0];
      args[0] = localSocket;
      return Reflect.apply(originalListen, this, args);
    });
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    try {
      const tokenPath = join(dir, 'control.token');
      handle = await startControlPlane({ socketPath: join(dir, 'control.sock'), tokenPath, ...makeDeps() });
      const tok = JSON.parse(readFileSync(tokenPath, 'utf8'));
      expect(tok.socket).toBe(pipe);
      expect(tok.socket).toBe(controlSocketAddress(join(dir, 'control.sock'), 'win32'));
      const denied = await rawRequest(localSocket, [JSON.stringify({ ...tok, token: 'wrong', op: 'status' }) + '\n']);
      expect(denied).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
      const allowed = await rawRequest(localSocket, [JSON.stringify({ ...tok, op: 'status' }) + '\n']);
      expect(allowed).toMatchObject({ ok: true });
      await handle.close(); handle = null;
      expect(existsSync(tokenPath)).toBe(false);
    } finally {
      if (handle) { await handle.close(); handle = null; }
      Object.defineProperty(process, 'platform', platform);
      listen.mockRestore();
    }
  });

  it('reassembles a request split across multiple data chunks (newline straddling)', async () => {
    const { socketPath, tokenPath } = await boot();
    const tok = JSON.parse(readFileSync(tokenPath, 'utf8'));
    const full = JSON.stringify({ token: tok.token, nonce: tok.nonce, op: 'project.list' }) + '\n';
    // Split mid-payload AND put the newline in its own trailing chunk.
    const mid = Math.floor(full.length / 2);
    const resp = await rawRequest(socketPath, [full.slice(0, mid), full.slice(mid, -1), '\n']);
    expect(resp).toMatchObject({ ok: true });
    expect(Array.isArray(resp.value)).toBe(true);
  });

  it('handles a request with NO trailing newline that half-closes (end-path framing)', async () => {
    const { socketPath, tokenPath } = await boot();
    const tok = JSON.parse(readFileSync(tokenPath, 'utf8'));
    // No '\n' — the client just ends the stream after the payload.
    const resp = await rawRequest(socketPath, [
      JSON.stringify({ token: tok.token, nonce: tok.nonce, op: 'project.list' })
    ]);
    expect(resp).toMatchObject({ ok: true });
  });

  it('rejects a bad token over the wire', async () => {
    const { socketPath } = await boot();
    const resp = await rawRequest(socketPath, [
      JSON.stringify({ token: 'wrong', nonce: 'wrong', op: 'status' }) + '\n'
    ]);
    expect(resp).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
  });

  it('dispatches an unbound operator mutation when no confirmer is wired', async () => {
    const closeTerminal = vi.fn(() => true);
    const { socketPath, tokenPath } = await boot({ closeTerminal });
    const tok = JSON.parse(readFileSync(tokenPath, 'utf8'));
    const allowed = await rawRequest(socketPath, [
      JSON.stringify({ token: tok.token, nonce: tok.nonce, op: 'term.close', args: { sessionId: 's1' } }) + '\n'
    ]);
    expect(allowed).toMatchObject({ ok: true, value: true });
    expect(closeTerminal).toHaveBeenCalledWith('s1');
  });

  it('honors a wired confirmer that denies an unbound operator mutation', async () => {
    const closeTerminal = vi.fn(() => true);
    const confirmOperatorMutation = vi.fn(async () => false);
    const { socketPath, tokenPath } = await boot({ closeTerminal, confirmOperatorMutation });
    const tok = JSON.parse(readFileSync(tokenPath, 'utf8'));
    const denied = await rawRequest(socketPath, [
      JSON.stringify({ token: tok.token, nonce: tok.nonce, op: 'term.close', args: { sessionId: 's1' } }) + '\n'
    ]);
    expect(denied).toMatchObject({ ok: false, code: 'CANCELLED' });
    expect(confirmOperatorMutation).toHaveBeenCalledWith('term.close', { sessionId: 's1' });
    expect(closeTerminal).not.toHaveBeenCalled();
  });

  it('dispatches an unbound operator mutation only after native confirmation', async () => {
    const closeTerminal = vi.fn(() => true);
    const { socketPath, tokenPath } = await boot({
      closeTerminal,
      confirmOperatorMutation: async () => true
    });
    const tok = JSON.parse(readFileSync(tokenPath, 'utf8'));
    const allowed = await rawRequest(socketPath, [
      JSON.stringify({ token: tok.token, nonce: tok.nonce, op: 'term.close', args: { sessionId: 's1' } }) + '\n'
    ]);
    expect(allowed).toMatchObject({ ok: true, value: true });
    expect(closeTerminal).toHaveBeenCalledWith('s1');
  });

  it('applies native confirmation to product-server Team mutations', async () => {
    const launch = vi.fn(async () => ({ ok: true as const, value: { kind: 'job' as const, id: 'ex-1' } }));
    const confirmOperatorMutation = vi.fn(async () => true);
    const { socketPath, tokenPath } = await boot({
      confirmOperatorMutation,
      teamOps: { ...makeDeps().teamOps!, launch }
    });
    const tok = JSON.parse(readFileSync(tokenPath, 'utf8'));
    const args = { teamId: 't1', projectId: 'p1', goal: 'ship', mode: 'structured' };
    const allowed = await rawRequest(socketPath, [
      JSON.stringify({ token: tok.token, nonce: tok.nonce, op: 'team.launch', args }) + '\n'
    ]);
    expect(allowed).toMatchObject({ ok: true, value: { id: 'ex-1' } });
    expect(confirmOperatorMutation).toHaveBeenCalledWith('team.launch', args);
    expect(launch).toHaveBeenCalledWith(args);
  });

  it('skips native confirmation for a verified product-server term.create', async () => {
    const createTerminal = vi.fn(() => ({ ok: true as const, value: { id: 's-ps' } as any }));
    const confirmOperatorMutation = vi.fn(async () => false);
    const { socketPath, tokenPath } = await boot({
      createTerminal,
      confirmOperatorMutation,
      verifyProductServerCredential: (credential) => credential === 'product-secret'
    });
    const tok = JSON.parse(readFileSync(tokenPath, 'utf8'));
    const allowed = await rawRequest(socketPath, [
      JSON.stringify({
        token: tok.token,
        nonce: tok.nonce,
        op: 'term.create',
        callerCredential: 'product-secret',
        args: { projectId: 'p1', profile: 'claude', prompt: 'hi' }
      }) + '\n'
    ]);
    expect(allowed).toMatchObject({ ok: true });
    expect(confirmOperatorMutation).not.toHaveBeenCalled();
    expect(createTerminal).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'p1', profile: 'claude', prompt: 'hi' }),
      { class: 'product-server' }
    );
  });

  it('still confirms an unbound operator term.create', async () => {
    const createTerminal = vi.fn(() => ({ ok: true as const, value: { id: 's-op' } as any }));
    const confirmOperatorMutation = vi.fn(async () => false);
    const { socketPath, tokenPath } = await boot({
      createTerminal,
      confirmOperatorMutation,
      verifyProductServerCredential: (credential) => credential === 'product-secret'
    });
    const tok = JSON.parse(readFileSync(tokenPath, 'utf8'));
    const denied = await rawRequest(socketPath, [
      JSON.stringify({
        token: tok.token,
        nonce: tok.nonce,
        op: 'term.create',
        args: { projectId: 'p1', profile: 'claude' }
      }) + '\n'
    ]);
    expect(denied).toMatchObject({ ok: false, code: 'CANCELLED' });
    expect(confirmOperatorMutation).toHaveBeenCalledWith('term.create', expect.objectContaining({ projectId: 'p1' }));
    expect(createTerminal).not.toHaveBeenCalled();
  });

  it('still forbids an agent-class term.create even with a product-server secret', async () => {
    const createTerminal = vi.fn();
    const confirmOperatorMutation = vi.fn(async () => true);
    const { socketPath, tokenPath } = await boot({
      createTerminal: createTerminal as any,
      confirmOperatorMutation,
      verifyProductServerCredential: (credential) => credential === 'product-secret'
    });
    const tok = JSON.parse(readFileSync(tokenPath, 'utf8'));
    const denied = await rawRequest(socketPath, [
      JSON.stringify({
        token: tok.token,
        nonce: tok.nonce,
        op: 'term.create',
        callerSessionId: 'sess-agent',
        callerCredential: 'product-secret',
        args: { projectId: 'p1', profile: 'claude' }
      }) + '\n'
    ]);
    expect(denied).toMatchObject({ ok: false, code: 'FORBIDDEN_AGENT' });
    expect(createTerminal).not.toHaveBeenCalled();
    expect(confirmOperatorMutation).not.toHaveBeenCalled();
  });

  it('runs plugin.reload without native confirmation', async () => {
    const reload = vi.fn(async () => ({ id: 'demo' }));
    const confirmOperatorMutation = vi.fn(async () => false);
    const { socketPath, tokenPath } = await boot({
      confirmOperatorMutation,
      pluginHost: {
        install: vi.fn(),
        enable: vi.fn(),
        disable: vi.fn(),
        remove: vi.fn(),
        reload,
        search: vi.fn(),
        outdated: vi.fn(),
        update: vi.fn(),
        listMarketplaces: vi.fn(),
        addMarketplace: vi.fn(),
        refreshMarketplace: vi.fn(),
        removeMarketplace: vi.fn(),
        cliContributions: vi.fn(),
        runCliCommand: vi.fn(),
        logs: vi.fn()
      }
    });
    const tok = JSON.parse(readFileSync(tokenPath, 'utf8'));
    const allowed = await rawRequest(socketPath, [
      JSON.stringify({ token: tok.token, nonce: tok.nonce, op: 'plugin.reload', args: { id: 'demo' } }) + '\n'
    ]);
    expect(allowed).toMatchObject({ ok: true, value: { id: 'demo' } });
    expect(confirmOperatorMutation).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledWith('demo');
  });

  it('routes plugin update-all and rejects conflicting id selectors', async () => {
    const value = { updated: ['sample'], failed: [] };
    const updateAll = vi.fn(async () => value);
    const { socketPath, tokenPath } = await boot({ pluginHost: { updateAll } as any });
    const tok = JSON.parse(readFileSync(tokenPath, 'utf8'));
    const request = (args: unknown) => rawRequest(socketPath, [JSON.stringify({ token: tok.token, nonce: tok.nonce, op: 'plugin.update', args }) + '\n']);
    expect(await request({ all: true })).toMatchObject({ ok: true, value });
    expect(updateAll).toHaveBeenCalledTimes(1);
    expect(await request({ id: 'sample', all: true })).toMatchObject({ ok: false, code: 'BAD_ARGS' });
    expect(await request({})).toMatchObject({ ok: false, code: 'BAD_ARGS' });
  });

  it('reports unsupported bulk updates on an attached host without using another runtime', async () => {
    const result = await dispatchOp('plugin.update', { all: true }, makeDeps({ pluginHost: {} as any }));
    expect(result).toMatchObject({ ok: false, message: 'Bulk update is unavailable' });
  });

  it('runs plugin CLI contribution ops over the socket without native confirmation', async () => {
    const cliContributions = vi.fn(async () => [
      { pluginId: 'tasks', name: 'tasks', summary: 'Plan and track work' }
    ]);
    const runCliCommand = vi.fn(async () => ({ exitCode: 0, stdout: 'TASK-1 added\n' }));
    const confirmOperatorMutation = vi.fn(async () => false);
    const { socketPath, tokenPath } = await boot({
      confirmOperatorMutation,
      pluginHost: {
        cliContributions,
        runCliCommand
      } as any
    });
    const tok = JSON.parse(readFileSync(tokenPath, 'utf8'));
    const listed = await rawRequest(socketPath, [
      JSON.stringify({ token: tok.token, nonce: tok.nonce, op: 'plugin.contributions' }) + '\n'
    ]);
    expect(listed).toMatchObject({
      ok: true,
      value: [{ pluginId: 'tasks', name: 'tasks', summary: 'Plan and track work' }]
    });

    const ran = await rawRequest(socketPath, [
      JSON.stringify({
        token: tok.token,
        nonce: tok.nonce,
        op: 'plugin.cli',
        args: { id: 'tasks', argv: ['tasks', 'add', 'write report'], projectId: 'p1' }
      }) + '\n'
    ]);
    expect(ran).toMatchObject({ ok: true, value: { exitCode: 0, stdout: 'TASK-1 added\n' } });
    expect(confirmOperatorMutation).not.toHaveBeenCalled();
    expect(cliContributions).toHaveBeenCalledOnce();
    expect(runCliCommand).toHaveBeenCalledWith('tasks', ['tasks', 'add', 'write report'], { projectId: 'p1' });
  });

  it('lets authenticated plugin work complete beyond the handshake timeout', async () => {
    const runCliCommand = vi.fn(async () => {
      await new Promise(resolve => setTimeout(resolve, 10_100));
      return { exitCode: 0, stdout: 'prepared' };
    });
    const { socketPath, tokenPath } = await boot({ pluginHost: { runCliCommand } as any });
    const { token, nonce } = JSON.parse(readFileSync(tokenPath, 'utf8'));
    const result = await rawRequest(socketPath, [JSON.stringify({ token, nonce, op: 'plugin.cli', args: { id: 'fixture', argv: ['open'] } }) + '\n']);
    expect(result).toEqual({ ok: true, value: { exitCode: 0, stdout: 'prepared' } });
    expect(runCliCommand).toHaveBeenCalledOnce();
  }, 20_000);

  it('still enforces a finite deadline for authenticated plugin work', async () => {
    const nativeTimeout = globalThis.setTimeout;
    const timers = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((...args: Parameters<typeof setTimeout>) => {
      if (args[1] === 300_000) args[1] = 25;
      return nativeTimeout(...args);
    }) as typeof setTimeout);
    let complete!: (value: { exitCode: number }) => void;
    try {
      const runCliCommand = vi.fn(() => new Promise(resolve => { complete = resolve; }));
      const { socketPath, tokenPath } = await boot({ pluginHost: { runCliCommand } as any });
      const { token, nonce } = JSON.parse(readFileSync(tokenPath, 'utf8'));
      const result = await rawRequest(socketPath, [JSON.stringify({ token, nonce, op: 'plugin.cli', args: { id: 'fixture', argv: ['run'] } }) + '\n']);
      expect(result).toMatchObject({ ok: false, code: 'TIMEOUT', message: 'plugin command timed out' });
      expect(runCliCommand).toHaveBeenCalledOnce();
      complete({ exitCode: 0 });
    } finally {
      timers.mockRestore();
    }
  });

  it.each(['plugin.install', 'plugin.update', 'plugin.outdated'])('lets authenticated %s finish beyond the handshake deadline', async op => {
    const nativeTimeout = globalThis.setTimeout;
    const timers = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((...args: Parameters<typeof setTimeout>) => {
      if (args[1] === 10_000) args[1] = 25;
      return nativeTimeout(...args);
    }) as typeof setTimeout);
    try {
      const work = vi.fn(async () => { await new Promise(resolve => nativeTimeout(resolve, 75)); return { id: 'fixture' }; });
      const { socketPath, tokenPath } = await boot({ pluginHost: { install: work, update: work, outdated: work } as any });
      const { token, nonce } = JSON.parse(readFileSync(tokenPath, 'utf8'));
      const result = await rawRequest(socketPath, [JSON.stringify({ token, nonce, op, args: { id: 'fixture', source: 'git:https://example.com/plugin.git' } }) + '\n']);
      expect(result).toEqual({ ok: true, value: { id: 'fixture' } });
      expect(work).toHaveBeenCalledOnce();
    } finally { timers.mockRestore(); }
  });

  it.each(['plugin.install', 'plugin.update', 'plugin.outdated'])('keeps a finite deadline for authenticated %s', async op => {
    const nativeTimeout = globalThis.setTimeout;
    const timers = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((...args: Parameters<typeof setTimeout>) => {
      if (args[1] === 300_000) args[1] = 25;
      return nativeTimeout(...args);
    }) as typeof setTimeout);
    let complete!: (value: unknown) => void;
    try {
      const work = vi.fn(() => new Promise(resolve => { complete = resolve; }));
      const { socketPath, tokenPath } = await boot({ pluginHost: { install: work, update: work, outdated: work } as any });
      const { token, nonce } = JSON.parse(readFileSync(tokenPath, 'utf8'));
      const result = await rawRequest(socketPath, [JSON.stringify({ token, nonce, op, args: { id: 'fixture', source: 'git:https://example.com/plugin.git' } }) + '\n']);
      expect(result).toMatchObject({ ok: false, code: 'TIMEOUT', message: 'plugin command timed out' });
      expect(work).toHaveBeenCalledOnce();
      complete({ id: 'fixture' });
    } finally { timers.mockRestore(); }
  });

  it('gives launch-class ops a longer deadline than everything else', () => {
    expect(LAUNCH_REQUEST_TIMEOUT_MS).toBe(30_000);
    expect(requestTimeoutMsForOp('term.create')).toBe(30_000);
    expect(requestTimeoutMsForOp('team.launch')).toBe(90_000);
    for (const op of ['status', 'term.list', 'team.status', 'team.preview', 'product.invoke', 'agent.send']) {
      expect(requestTimeoutMsForOp(op)).toBe(10_000);
    }
  });

  function shortenTimers(map: Record<number, number>) {
    const nativeTimeout = globalThis.setTimeout;
    const delays: number[] = [];
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((...args: Parameters<typeof setTimeout>) => {
      delays.push(args[1] as number);
      if (typeof args[1] === 'number' && map[args[1]] !== undefined) args[1] = map[args[1]];
      return nativeTimeout(...args);
    }) as typeof setTimeout);
    return { delays, nativeTimeout, restore: () => spy.mockRestore() };
  }

  it('lets term.create outlive the 10s guard and arms the launch deadline', async () => {
    const t = shortenTimers({ 10_000: 25 });
    try {
      const createTerminal = vi.fn(async () => { await new Promise(resolve => t.nativeTimeout(resolve, 100)); return { ok: true as const, value: { id: 'slow' } as any }; });
      const { socketPath, tokenPath } = await boot({ createTerminal: createTerminal as any });
      const { token, nonce } = JSON.parse(readFileSync(tokenPath, 'utf8'));
      const result = await rawRequest(socketPath, [JSON.stringify({ token, nonce, op: 'term.create', args: { projectId: 'p1', profile: 'claude' } }) + '\n']);
      expect(result).toEqual({ ok: true, value: { id: 'slow' } });
      expect(t.delays).toContain(30_000);
    } finally { t.restore(); }
  });

  it.each([
    { ok: true, value: { kind: 'job', id: 'ex-slow' } },
    { ok: false, code: 'ADMISSION_FAILED', message: 'Cursor seat cannot start' }
  ] as const)('preserves a slow team.launch result after the normal deadline (ok=$ok)', async (reply) => {
    const t = shortenTimers({ 10_000: 25 });
    try {
      const launch = vi.fn(async () => {
        await new Promise(resolve => t.nativeTimeout(resolve, 100));
        return reply;
      });
      const { socketPath, tokenPath } = await boot({
        confirmOperatorMutation: async () => true,
        teamOps: { ...makeDeps().teamOps!, launch }
      });
      const { token, nonce } = JSON.parse(readFileSync(tokenPath, 'utf8'));
      const args = { teamId: 't1', projectId: 'p1', goal: 'ship', mode: 'structured' };
      const result = await rawRequest(socketPath, [JSON.stringify({ token, nonce, op: 'team.launch', args }) + '\n']);
      expect(result).toEqual(reply);
      expect(launch).toHaveBeenCalledOnce();
      expect(t.delays).toContain(90_000);
    } finally { t.restore(); }
  });

  it('still enforces a finite deadline for term.create', async () => {
    const t = shortenTimers({ 30_000: 25 });
    try {
      const createTerminal = vi.fn(() => new Promise(() => {}));
      const { socketPath, tokenPath } = await boot({ createTerminal: createTerminal as any });
      const { token, nonce } = JSON.parse(readFileSync(tokenPath, 'utf8'));
      const result = await rawRequest(socketPath, [JSON.stringify({ token, nonce, op: 'term.create', args: { projectId: 'p1', profile: 'claude' } }) + '\n']);
      expect(result).toMatchObject({ ok: false, code: 'TIMEOUT', message: 'request timed out' });
    } finally { t.restore(); }
  });

  it('keeps the 10s guard for non-launch ops', async () => {
    const t = shortenTimers({ 10_000: 25 });
    try {
      const status = vi.fn(() => new Promise(() => {}));
      const { socketPath, tokenPath } = await boot({ teamOps: { status } as any });
      const { token, nonce } = JSON.parse(readFileSync(tokenPath, 'utf8'));
      const result = await rawRequest(socketPath, [JSON.stringify({ token, nonce, op: 'team.status', args: { id: 't1' } }) + '\n']);
      expect(result).toMatchObject({ ok: false, code: 'TIMEOUT', message: 'request timed out' });
      expect(t.delays).not.toContain(30_000);
    } finally { t.restore(); }
  });

  it('term.submit: the deadline fires TIMEOUT and aborts the signal the handler was given', async () => {
    const t = shortenTimers({ 135_000: 25 });
    try {
      let seen: { signal?: AbortSignal; deadlineAt?: number } | undefined;
      const submitTerminalText = vi.fn((_input: unknown, _caller: unknown, ctx?: { signal?: AbortSignal; deadlineAt?: number }) => {
        seen = ctx;
        return new Promise<never>(() => {});
      });
      const { socketPath, tokenPath } = await boot({
        submitTerminalText: submitTerminalText as any,
        verifyProductServerCredential: (credential) => credential === 'product-secret'
      });
      const tok = JSON.parse(readFileSync(tokenPath, 'utf8'));
      const before = Date.now();
      const result = await rawRequest(socketPath, [JSON.stringify({
        token: tok.token, nonce: tok.nonce, op: 'term.submit', callerCredential: 'product-secret',
        args: { sessionId: 's', projectId: 'p1', text: 'x' }
      }) + '\n']);
      expect(result).toMatchObject({ ok: false, code: 'TIMEOUT' });
      expect(seen?.signal?.aborted).toBe(true);
      expect(seen?.deadlineAt).toBeGreaterThanOrEqual(before + 135_000);
    } finally { t.restore(); }
  });

  it('removes the socket + token file on close', async () => {
    const { socketPath, tokenPath } = await boot();
    await handle!.close();
    handle = null;
    expect(existsSync(socketPath)).toBe(false);
    expect(existsSync(tokenPath)).toBe(false);
  });
});


describe('schedule definition control operations', () => {
  it.each(['get', 'reload', 'update'])('dispatches %s to the owning scheduler', async action => {
    const method = vi.fn(async () => ({ ok: true as const, value: {} as any }));
    const deps = makeDeps({ getSchedule: method, reloadSchedule: method, updateSchedule: method });
    expect(await dispatchOp(`sched.${action}`, { id: 'task', patch: { prompt: 'New', every: '1h' } }, deps)).toMatchObject({ ok: true });
    expect(method).toHaveBeenCalledWith(...(action === 'update' ? ['task', { prompt: 'New', every: '1h' }] : ['task']));
    expect(await dispatchOp(`sched.${action}`, {}, deps)).toMatchObject({ ok: false, code: 'BAD_ARGS' });
    expect(await dispatchOp(`sched.${action}`, { id: 'task', patch: { prompt: 'New' } }, makeDeps())).toMatchObject({ ok: false, code: 'UNAVAILABLE' });
  });
  it.each([{}, { status: {} }, { enabled: true }, { projectId: 'other' }, { every: '1h', cron: '* * * * *' }, { extraArgs: [1] }])('rejects invalid definition patches before calling the manager: %j', async patch => {
    const update = vi.fn();
    expect(await dispatchOp('sched.update', { id: 'task', patch }, makeDeps({ updateSchedule: update }))).toMatchObject({ ok: false, code: 'BAD_ARGS' });
    expect(update).not.toHaveBeenCalled();
  });
});

describe('dispatchOp sched.runs / sched.retry / sched.dismiss', () => {
  const ref = { scheduleId: 's', runId: 'r' };
  const bare = {} as ControlPlaneDeps;

  it('is UNAVAILABLE when the dependency is absent', async () => {
    expect(await dispatchOp('sched.runs', {}, bare, { class: 'operator' })).toMatchObject({ ok: false, code: 'UNAVAILABLE' });
    expect(await dispatchOp('sched.retry', { refs: [ref] }, bare, { class: 'operator' })).toMatchObject({ ok: false, code: 'UNAVAILABLE' });
    expect(await dispatchOp('sched.dismiss', { refs: [ref] }, bare, { class: 'operator' })).toMatchObject({ ok: false, code: 'UNAVAILABLE' });
  });

  it('rejects malformed args with BAD_ARGS', async () => {
    const deps = { queryScheduleRuns: vi.fn(), retryScheduleRuns: vi.fn(), dismissScheduleRuns: vi.fn() } as unknown as ControlPlaneDeps;
    expect(await dispatchOp('sched.runs', { query: { limit: 0 } }, deps, { class: 'operator' })).toMatchObject({ ok: false, code: 'BAD_ARGS' });
    expect(await dispatchOp('sched.retry', { refs: [] }, deps, { class: 'operator' })).toMatchObject({ ok: false, code: 'BAD_ARGS' });
    expect(await dispatchOp('sched.retry', { refs: Array(51).fill(ref) }, deps, { class: 'operator' })).toMatchObject({ ok: false, code: 'BAD_ARGS' });
    expect(await dispatchOp('sched.dismiss', { refs: Array(201).fill(ref) }, deps, { class: 'operator' })).toMatchObject({ ok: false, code: 'BAD_ARGS' });
    expect(deps.queryScheduleRuns).not.toHaveBeenCalled();
    expect(deps.retryScheduleRuns).not.toHaveBeenCalled();
    expect(deps.dismissScheduleRuns).not.toHaveBeenCalled();
  });

  it('delegates validated input to the dependencies', async () => {
    const deps = {
      queryScheduleRuns: vi.fn(async () => ({ ok: true, value: { rows: [], total: 0, truncated: false } })),
      retryScheduleRuns: vi.fn(async () => ({ ok: true, value: [] })),
      dismissScheduleRuns: vi.fn(async () => ({ ok: true, value: 1 }))
    } as unknown as ControlPlaneDeps;
    expect(await dispatchOp('sched.runs', { query: { state: 'all' } }, deps, { class: 'operator' })).toMatchObject({ ok: true });
    expect(await dispatchOp('sched.runs', {}, deps, { class: 'operator' })).toMatchObject({ ok: true });
    expect(deps.queryScheduleRuns).toHaveBeenNthCalledWith(1, { state: 'all' });
    expect(deps.queryScheduleRuns).toHaveBeenNthCalledWith(2, {});
    expect(await dispatchOp('sched.retry', { refs: [ref] }, deps, { class: 'operator' })).toEqual({ ok: true, value: [] });
    expect(await dispatchOp('sched.dismiss', { refs: [ref] }, deps, { class: 'operator' })).toEqual({ ok: true, value: 1 });
    expect(deps.retryScheduleRuns).toHaveBeenCalledWith([ref]);
    expect(deps.dismissScheduleRuns).toHaveBeenCalledWith([ref]);
  });
});

describe('config.cliFinishedRetention.preview', () => {
  it('is refused for agent and orchestrator callers but allowed for product-server', () => {
    const verify = (credential: unknown) => credential === 'product-secret';
    const op = 'config.cliFinishedRetention.preview';
    expect(authorizeRequest({ ...EXPECTED, op, callerSessionId: 'agent-1' }, EXPECTED)).toMatchObject({ ok: false, code: 'FORBIDDEN_AGENT' });
    expect(authorizeRequest({ ...EXPECTED, op, callerCredential: 'product-secret' }, EXPECTED, undefined, undefined, verify))
      .toMatchObject({ ok: true, caller: 'product-server' });
  });
  it('passes the untrusted policy to main untouched and returns the count', async () => {
    const preview = vi.fn(() => 3);
    const policy = { maxPerProject: 'junk' };
    expect(await dispatchOp('config.cliFinishedRetention.preview', { policy }, makeDeps({ previewCliFinishedRetention: preview }), { class: 'product-server' }))
      .toEqual({ ok: true, value: 3 });
    expect(preview).toHaveBeenCalledWith(policy);
  });
  it('reports unavailable when main has no retention service', async () => {
    expect(await dispatchOp('config.cliFinishedRetention.preview', { policy: {} }, makeDeps(), { class: 'product-server' }))
      .toMatchObject({ ok: false, code: 'UNAVAILABLE' });
  });
});

describe('term.insert / term.submit (#861)', () => {
  const verify = (credential: unknown) => credential === 'product-secret';
  const isOrch = (id: string) => id === 'orch-1';
  const verifySession = (id: string, credential: unknown) => id === 'orch-1' && credential === 'bound-token';

  it.each(['term.insert', 'term.submit'])('allows product-server and operator %s', (op) => {
    expect(authorizeRequest({ ...EXPECTED, op, callerCredential: 'product-secret' }, EXPECTED, undefined, undefined, verify))
      .toMatchObject({ ok: true, caller: 'product-server' });
    expect(authorizeRequest({ ...EXPECTED, op }, EXPECTED)).toMatchObject({ ok: true, caller: 'operator' });
  });

  it.each(['term.insert', 'term.submit'])('refuses agent and orchestrator callers %s with FORBIDDEN_AGENT', (op) => {
    expect(authorizeRequest({ ...EXPECTED, op, callerSessionId: 'sess-1' }, EXPECTED))
      .toMatchObject({ ok: false, code: 'FORBIDDEN_AGENT' });
    expect(authorizeRequest({ ...EXPECTED, op, callerSessionId: 'orch-1', callerCredential: 'bound-token' }, EXPECTED, isOrch, verifySession))
      .toMatchObject({ ok: false, code: 'FORBIDDEN_AGENT' });
  });

  it('gives term.submit the approval-sheet deadline and leaves insert on the default', () => {
    expect(requestTimeoutMsForOp('term.submit')).toBeGreaterThan(120_000);
    expect(requestTimeoutMsForOp('term.insert')).toBe(requestTimeoutMsForOp('term.get'));
  });

  it.each(['term.insert', 'term.submit'] as const)('%s validates the payload shape before calling main', async (op) => {
    const handler = vi.fn();
    const deps = makeDeps({ insertTerminalText: handler, submitTerminalText: handler });
    for (const args of [
      {}, { sessionId: 's', projectId: 'p' }, { sessionId: 's', text: 'x' }, { projectId: 'p', text: 'x' },
      { sessionId: 's', projectId: 'p', text: 5 }, { sessionId: 's', projectId: 'p', text: 'x', pluginId: 7 },
      { sessionId: 's'.repeat(257), projectId: 'p', text: 'x' }
    ]) {
      expect(await dispatchOp(op, args, deps, { class: 'product-server' })).toMatchObject({ ok: false, code: 'BAD_ARGS' });
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it.each([
    ['term.insert', 'insertTerminalText'],
    ['term.submit', 'submitTerminalText']
  ] as const)('%s hands the parsed input and caller class to its handler', async (op, key) => {
    const handler = vi.fn(async () => ({ ok: true as const, value: { inserted: true as const, draftWasPending: false } }));
    const result = await dispatchOp(op, { sessionId: 's', projectId: 'p', pluginId: 'plug', text: 'hi', extra: 1 },
      makeDeps({ [key]: handler } as Partial<ControlPlaneDeps>), { class: 'product-server' });
    expect(result).toMatchObject({ ok: true });
    expect(handler).toHaveBeenCalledWith({ sessionId: 's', projectId: 'p', pluginId: 'plug', text: 'hi' }, 'product-server', {});
  });

  it.each(['term.insert', 'term.submit'])('%s reports UNAVAILABLE when main wires no handler', async (op) => {
    expect(await dispatchOp(op, { sessionId: 's', projectId: 'p', text: 'x' }, makeDeps(), { class: 'product-server' }))
      .toMatchObject({ ok: false, code: 'UNAVAILABLE' });
  });
});
