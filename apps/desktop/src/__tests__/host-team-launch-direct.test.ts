import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SQUAD_START_REFUSED_PREFIX } from '@zana-ai/zcc-contracts/runtime';
import type {
  SquadMemberControlRequest, SquadMemberDeliveryCompletion, SquadMemberDeliveryRequest, SquadMemberDeliveryResult, SquadMemberRuntimeRequest, SquadMemberStatus, SquadRuntimePreflightRequest,
  SquadRuntimePreflightResult
} from '@zana-ai/zcc-contracts/runtime';
import type { TeamLifecycleRecord } from '@zana-ai/zcc-server/services/launch/team-lifecycle-store';
import { providerFor } from '@zana-ai/zcc-host-daemon/harness/registry';
import { registerThreadProvider } from '@zana-ai/zcc-server/services/threads/thread-provider-catalog';

/**
 * Drives host.ts `authorizeTeamLaunch` / `launchTeam` through their real paths with
 * a faked pty layer and in-memory team/persona stores. Covers native-recovery
 * projection, squad worktree/cohort propagation, preauthorization binding checks,
 * idempotent replay, cold-start cancel, and failure responses.
 */
const h = vi.hoisted(() => {
  const root = (require('node:fs') as typeof import('node:fs')).mkdtempSync(
    require('node:path').join(require('node:os').tmpdir(), 'host-team-launch-direct-')
  );
  return {
    root,
    projects: [] as any[],
    config: {} as any,
    teams: [] as any[],
    personas: [] as any[],
    creates: [] as any[],
    closed: [] as string[],
    admit: null as null | ((...args: unknown[]) => unknown),
    createImpl: null as null | ((opts: any) => any),
    sessions: new Map<string, any>(),
    dispatchReady: null as null | ((...args: any[]) => any),
    modernMembers: new Map<string, SquadMemberRuntimeRequest>(),
    modernStopped: new Set<string>(),
    reserveOverride: null as null | ((reservation: any) => any),
    afterModernAck: null as null | ((recordId: string, slotId: string, acknowledged: boolean) => Promise<void>),
    squadOpts: undefined as any,
    reviewOpts: undefined as unknown as ConstructorParameters<typeof import('../squad-command-review.js').CliCommandReviews>[0],
    exitSeat: undefined as unknown as (sessionId: string) => Promise<void>,
    installedVersions: {} as Record<string, string>,
    drainOpts: undefined as any,
    runtime: {
      preflightSquadRuntime: vi.fn<(request: SquadRuntimePreflightRequest) => Promise<SquadRuntimePreflightResult>>(),
      createSquadMember: vi.fn<(request: SquadMemberRuntimeRequest) => Promise<{ threadId: string }>>(),
      activateSquadMember: vi.fn<(request: SquadMemberRuntimeRequest) => Promise<{ threadId: string }>>(),
      getSquadMemberStatus: vi.fn<(request: SquadMemberControlRequest) => Promise<SquadMemberStatus>>(),
      isSquadMemberLive: vi.fn<(threadId: string, projectId: string, generation: number) => Promise<boolean>>(),
      stopSquadMember: vi.fn<(threadId: string, projectId: string, generation: number) => Promise<boolean>>(),
      decideSquadCommand: vi.fn(async (_request: unknown) => true),
      deliverSquadMember: vi.fn<(request: SquadMemberDeliveryRequest) => Promise<SquadMemberDeliveryResult>>(),
      completeSquadMemberDelivery: vi.fn<(request: SquadMemberDeliveryCompletion) => Promise<SquadMemberDeliveryResult>>(),
      resumeSquadMember: vi.fn<(request: any) => Promise<any>>()
    }
  };
});

vi.stubEnv('ZCC_DATA_DIR', h.root);
vi.stubEnv('ZCC_EXECUTION_STORE', 'json');

vi.mock('@zana-ai/zcc-host-daemon/pty', () => ({
  PtyManager: class {
    setMcpBaseUrl() {}
    setProjectRoots() {}
    setRulesResolver() {} setAgentStateProbe() {}
    create(opts: any) {
      h.creates.push(opts);
      if (h.createImpl) return h.createImpl(opts);
      const session = { id: opts.preallocatedSessionId ?? opts.sessionId ?? `s${h.creates.length}`, status: 'running', projectId: opts.projectId, cohort: opts.cohort };
      h.sessions.set(session.id, session);
      return session;
    }
    getSession(id: string) { return h.sessions.get(id) ?? null; }
    list() { return [...h.sessions.values()]; }
    reply() {}
    setRestoreCapabilityId() {}
    async waitForReady(id: string) { return h.sessions.get(id); }
    on() { return this; }
    closeExpected(id: string) { h.closed.push(id); return !(h as { closeFails?: boolean }).closeFails; }
    close() { return true; }
  },
  isClaudeProfile: (p: string) => p === 'claude'
}));

vi.mock('@zana-ai/zcc-server/services/projects/store', () => ({
  store: {
    listProjects: () => h.projects,
    getConfig: () => h.config,
    getProjectSettings: () => ({}),
    createScratchSubfolder: () => '/tmp/scratch',
    ensureRemoteProjectLocalDir: (project: unknown) => project
  },
  scratchWorkspaceRoot: () => '/tmp/scratch-root',
  worktreeRoot: () => '/tmp/zcc-worktrees',
  worktreeTargetDir: (_p: unknown, slug: string) => `/tmp/zcc-worktrees/${slug}`
}));

vi.mock('@zana-ai/zcc-server/services/agents/persona-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@zana-ai/zcc-server/services/agents/persona-store')>();
  class FakePersonaStore extends actual.PersonaStore {
    list() { return h.personas; }
    start() {}
    stop() {}
    refresh() {}
    rebindProjects() {}
  }
  return { ...actual, PersonaStore: FakePersonaStore };
});

vi.mock('@zana-ai/zcc-server/services/agents/team-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@zana-ai/zcc-server/services/agents/team-store')>();
  class FakeTeamStore extends actual.TeamStore {
    list() { return h.teams; }
    start() {}
    stop() {}
    refresh() {}
    rebindProjects() {}
  }
  return { ...actual, TeamStore: FakeTeamStore };
});

vi.mock('@zana-ai/zcc-server/services/launch/team-lifecycle-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@zana-ai/zcc-server/services/launch/team-lifecycle-store')>();
  return {
    ...actual,
    createTeamLifecycleIntegration: (...args: Parameters<typeof actual.createTeamLifecycleIntegration>) => {
      const integration = actual.createTeamLifecycleIntegration(...args);
      h.exitSeat = id => integration.onSessionExit(id);
      return integration;
    },
    createTeamLifecycleStore: (...args: Parameters<typeof actual.createTeamLifecycleStore>) => {
      const store = actual.createTeamLifecycleStore(...args);
      const acknowledge = store.acknowledgeModernWorker;
      // Test seam: run a hook strictly after main's acknowledge commits and before activation.
      store.acknowledgeModernWorker = async (recordId, slotId, generation, threadId) => {
        const acknowledged = await acknowledge(recordId, slotId, generation, threadId);
        await h.afterModernAck?.(recordId, slotId, acknowledged);
        return acknowledged;
      };
      const getRecord = store.get;
      // Test seam: a read failure after the launch was recorded as complete.
      const completeRecord = store.complete;
      const gate = h as { readFails?: 'armed' | 'fire' };
      store.complete = async (...completeArgs: Parameters<typeof completeRecord>) => {
        const out = await completeRecord(...completeArgs);
        if (gate.readFails === 'armed') gate.readFails = 'fire';
        return out;
      };
      store.get = async (...getArgs: Parameters<typeof getRecord>) => {
        if (gate.readFails === 'fire') throw new Error('lifecycle read failed');
        return getRecord(...getArgs);
      };
      const reserve = store.reserveModernWorker;
      // Test seam: let a test reshape the reservation main receives (e.g. a fenced, non-creatable one).
      store.reserveModernWorker = async (...reserveArgs: Parameters<typeof reserve>) => {
        const reservation = await reserve(...reserveArgs);
        return h.reserveOverride ? h.reserveOverride(reservation) : reservation;
      };
      return store;
    }
  };
});

vi.mock('../squad-command-review.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../squad-command-review.js')>();
  return { ...actual, CliCommandReviews: class extends actual.CliCommandReviews {
    constructor(options: typeof h.reviewOpts) {
      super(options);
      h.reviewOpts = options;
    }
  } };
});

// Capture main's wiring callbacks so the Modern delivery/settlement/status seams run directly.
vi.mock('@zana-ai/zcc-server/services/execution/service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@zana-ai/zcc-server/services/execution/service')>();
  const Wrapped = new Proxy(actual.SquadExecutionService, {
    construct(target, args, newTarget) { h.squadOpts = args[0]; return Reflect.construct(target, args, newTarget); }
  });
  return { ...actual, SquadExecutionService: Wrapped };
});
vi.mock('@zana-ai/zcc-server/services/execution/execution-delivery-drain', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@zana-ai/zcc-server/services/execution/execution-delivery-drain')>();
  const Wrapped = new Proxy(actual.ExecutionDeliveryDrainService, {
    construct(target, args, newTarget) { h.drainOpts = args[0]; return Reflect.construct(target, args, newTarget); }
  });
  return { ...actual, ExecutionDeliveryDrainService: Wrapped };
});

// These suites drive launches, not plugin admission (covered in dispatch-admission tests): admit everything.
vi.mock('../runtime/dispatch-admission.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../runtime/dispatch-admission.js')>()), createMainDispatchAdmission: () => async (...args: unknown[]) => (h.admit ? h.admit(...args) : null) }));
// Pin the engine-tagged installed version per adapter; unset adapters keep the real probe.
vi.mock('@zana-ai/zcc-host-daemon/harness/harness-verify', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@zana-ai/zcc-host-daemon/harness/harness-verify')>();
  return {
    ...actual,
    installedHarnessVersion: async (...args: Parameters<typeof actual.installedHarnessVersion>) =>
      h.installedVersions[args[1]] ?? actual.installedHarnessVersion(...args)
  };
});
vi.mock('electron', () => ({
  safeStorage: { isEncryptionAvailable: () => false },
  app: {
    on: () => {},
    whenReady: () => new Promise(() => {}),
    getPath: () => h.root,
    setName: () => {},
    requestSingleInstanceLock: () => true,
    quit: () => {}
  },
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
  ipcMain: { handle: () => {}, on: () => {} },
  dialog: {}, shell: {}, screen: {},
  Menu: { setApplicationMenu: () => {}, buildFromTemplate: () => ({}) },
  nativeImage: { createFromPath: () => ({}) },
  powerMonitor: { on: () => {} }
}));
vi.mock('../updater.js', () => ({ createUpdater: () => ({}) }));
vi.mock('../runtime/runtime-supervisor.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../runtime/runtime-supervisor.js')>();
  return { ...actual, createProductRouteSquadRuntime: vi.fn(() => h.runtime) };
});
vi.mock('@zana-ai/zcc-host-daemon/mcp-config', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ensureMcpConfigForProject: () => '/tmp/p1/.mcp.json',
  ensureMcpConfigForProjectSync: () => '/tmp/p1/.mcp.json',
  alwaysOnPluginMcpAllowlist: () => []
}));

const host = await import('../host.js');
const { authorizeTeamLaunch, launchTeam } = host;

const projectDir = realpathSync(mkdtempSync(join(h.root, 'proj-')));
mkdirSync(projectDir, { recursive: true });

const persona = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: id.toUpperCase(), baseProfile: 'claude', ...extra });
let seq = 0;
let threadProviderHandles: Array<{ unregister(): void }> = [];

beforeEach(() => {
  threadProviderHandles.forEach(handle => handle.unregister());
  threadProviderHandles = [
    registerThreadProvider('test', { id: 'claude-code', displayName: 'Claude Code',
      capabilities: { supportsServiceTier: false, fork: 'none', supportsThreadArchive: false,
        supportsThreadRename: false, permissionModes: ['accept-edits', 'auto', 'full'], reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max'] }, composerActions: [] }),
    registerThreadProvider('test', { id: 'acp-opencode', displayName: 'OpenCode',
      capabilities: { supportsServiceTier: false, fork: 'none', supportsThreadArchive: false,
        supportsThreadRename: false, permissionModes: ['accept-edits', 'full'], reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max'] }, composerActions: [] })
  ];
  seq += 1;
  h.projects = [{ id: 'p1', name: 'Proj', path: projectDir }];
  h.config = { squadDefaultTransport: 'CLI', version: 1, theme: 'dark', shell: '/bin/zsh', claudeBinary: 'claude', fontSize: 13, lastProjectId: null };
  h.personas = [persona('orch'), persona('w1'), persona('w2')];
  h.teams = [{
    id: 'team1', name: 'Team One', orchestratorPersonaId: 'orch',
    slots: [{ personaId: 'w1', quantity: 2 }, { personaId: 'w2', label: 'Second' }]
  }];
  h.creates.length = 0;
  h.closed.length = 0;
  h.admit = null;
  h.sessions.clear();
  h.createImpl = null;
  h.afterModernAck = null;
  h.reserveOverride = null;
  h.installedVersions = {};
});

afterAll(() => {
  threadProviderHandles.forEach(handle => handle.unregister());
  vi.unstubAllEnvs();
  rmSync(h.root, { recursive: true, force: true });
});

const SLOT_IDS = ['0:w1:0', '0:w1:1', '1:w2:0', 'orchestrator:orch'];
const tasks = () => SLOT_IDS.map((slotId) => ({ initialTask: `task for ${slotId}` }));
const reqId = () => `req-${seq}-${Math.random().toString(36).slice(2)}`;

describe('authorizeTeamLaunch', () => {
  it('denies missing principal or request id', () => {
    expect(authorizeTeamLaunch(' ', 'team1', 'p1', 'r', {}, tasks())).toMatchObject({ ok: false, code: 'DENIED' });
    expect(authorizeTeamLaunch('c', 'team1', 'p1', ' ', {}, tasks())).toMatchObject({ ok: false, code: 'DENIED' });
  });

  it('reports unknown team / project / unsupported host', () => {
    expect(authorizeTeamLaunch('c', 'nope', 'p1', reqId(), {}, tasks())).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(authorizeTeamLaunch('c', 'team1', 'nope', reqId(), {}, tasks())).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    h.projects = [{ id: 'p1', name: 'Proj', path: projectDir, hostId: 'other-host' }];
    const result = authorizeTeamLaunch('c', 'team1', 'p1', reqId(), {}, tasks());
    expect(result.ok).toBe(false);
  });

  it('authorizes a bound SSH remote while keeping a secondary checkout blocked', () => {
    h.projects = [{ id: 'p1', name: 'Remote', path: projectDir, hostId: 'other-host', remote: { host: 'ssh-box' } }];
    expect(authorizeTeamLaunch('c', 'team1', 'p1', reqId(), {}, tasks())).toMatchObject({ ok: true });
    h.projects = [{ id: 'p1', name: 'Secondary', path: projectDir, hostId: 'other-host' }];
    expect(authorizeTeamLaunch('c', 'team1', 'p1', reqId(), {}, tasks()))
      .toMatchObject({ ok: false, code: 'HOST_UNSUPPORTED' });
  });

  it('rejects mismatched counts, invalid tasks, over-limit and unknown personas', () => {
    expect(authorizeTeamLaunch('c', 'team1', 'p1', reqId(), {}, tasks().slice(1))).toMatchObject({ ok: false, code: 'INVALID' });
    const blank = tasks(); blank[0].initialTask = '  ';
    expect(authorizeTeamLaunch('c', 'team1', 'p1', reqId(), {}, blank)).toMatchObject({ ok: false, message: 'invalid initial task' });
    const huge = tasks(); huge[1].initialTask = 'x'.repeat(65 * 1024);
    expect(authorizeTeamLaunch('c', 'team1', 'p1', reqId(), {}, huge)).toMatchObject({ ok: false, message: 'invalid initial task' });
    expect(authorizeTeamLaunch('c', 'team1', 'p1', reqId(), { maxLaunches: 2 }, tasks()))
      .toMatchObject({ ok: false, code: 'RESOURCE_LIMIT' });
    h.personas = [persona('orch'), persona('w1')];
    expect(authorizeTeamLaunch('c', 'team1', 'p1', reqId(), {}, tasks()))
      .toMatchObject({ ok: false, code: 'DENIED', message: 'unknown persona: w2' });
  });

  it('rejects automated skill selection for CLI Teams', () => {
    const slots = tasks();
    slots[0] = { ...slots[0], automatedSkillIds: ['zcc:built-in/test'] };
    expect(authorizeTeamLaunch('c', 'team1', 'p1', reqId(), {}, slots))
      .toMatchObject({ ok: false, code: 'INVALID', message: 'automated skill selection requires Modern Team transport' });
  });

  it('rejects duplicate automated skill ids before authorization', () => {
    h.teams[0] = { ...h.teams[0], transport: 'MODERN' };
    const slots = tasks();
    slots[0] = { ...slots[0], automatedSkillIds: ['zcc:built-in/test', 'zcc:built-in/test'] };
    expect(authorizeTeamLaunch('c', 'team1', 'p1', reqId(), {}, slots))
      .toMatchObject({ ok: false, code: 'INVALID', message: 'invalid initial task' });
  });

  it('issues per-slot authorizations, deadline, admission digest and honours native recovery', () => {
    const slots = tasks();
    const result = authorizeTeamLaunch('c', 'team1', 'p1', reqId(), { deadlineMs: 60_000 }, slots, 'freeform', 'digest-1', [
      { role: 'worker', slotId: '0:w1:0', personaId: 'w1', profileId: 'claude', nativeConversationId: 'native-1' } as never,
      { role: 'worker', slotId: '1:w2:0', personaId: 'other', profileId: 'claude', nativeConversationId: 'native-2' } as never
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.slots.map((s) => s.slotId)).toEqual(SLOT_IDS);
    expect(result.value.admissionDigest).toBe('digest-1');
    expect(result.value.context?.slots).toHaveLength(4);
    expect(result.value.slots.filter((s) => s.nativeRecovery)).toHaveLength(1);
    expect(result.value.slots[0].nativeRecovery).toMatchObject({ nativeConversationId: 'native-1' });
  });

  it('revokes already issued slots and denies when the principal concurrency limit is below the slot count', () => {
    const result = authorizeTeamLaunch('c', 'team1', 'p1', reqId(), { maxConcurrent: 2 }, tasks());
    expect(result).toMatchObject({ ok: false, code: 'DENIED', message: 'principal concurrent launch limit reached' });
  });

  it('caps an agent-driven launch at the saved Squad maxConcurrent even when the caller asks for more or nothing', () => {
    h.teams[0].limits = { maxConcurrent: 2 };
    expect(authorizeTeamLaunch('c', 'team1', 'p1', reqId(), {}, tasks()))
      .toMatchObject({ ok: false, code: 'DENIED', message: 'principal concurrent launch limit reached' });
    expect(authorizeTeamLaunch('c', 'team1', 'p1', reqId(), { maxConcurrent: 32 }, tasks()))
      .toMatchObject({ ok: false, code: 'DENIED', message: 'principal concurrent launch limit reached' });
  });

  it('re-sanitizes the saved Squad limits: a hand-edited out-of-range value never widens or breaks a launch', () => {
    h.teams[0].limits = { maxConcurrent: 9_999 };
    expect(authorizeTeamLaunch('c', 'team1', 'p1', reqId(), {}, tasks())).toMatchObject({ ok: true });
    h.teams[0].limits = 'junk';
    expect(authorizeTeamLaunch('c', 'team1', 'p1', reqId(), {}, tasks())).toMatchObject({ ok: true });
  });

  it('autonomous-team and freeform+teamLaunchEnabled mark bindings autonomous; same request id is idempotent', () => {
    h.config.teamLaunchEnabled = true;
    const id = reqId();
    expect(authorizeTeamLaunch('c', 'team1', 'p1', id, {}, tasks(), 'autonomous-team').ok).toBe(true);
    // second authorize with the same principal+request re-binds the same principal
    expect(authorizeTeamLaunch('c', 'team1', 'p1', id, {}, tasks(), 'freeform').ok).toBe(true);
  });

  it('denies when principal binding changes mid-run and revokes earlier slots on a denied decision', () => {
    const id = reqId();
    expect(authorizeTeamLaunch('c', 'team1', 'p1', id, { maxLaunches: 8 }, tasks()).ok).toBe(true);
    const changed = authorizeTeamLaunch('c', 'team1', 'p1', id, { maxLaunches: 4, maxConcurrent: 1 }, tasks());
    expect(changed).toMatchObject({ ok: false });
  });

  it('caps expansion at the worker ceiling (with and without an orchestrator)', () => {
    const rows = Array.from({ length: 12 }, () => ({ personaId: 'w1', quantity: 99 }));
    h.teams = [{ id: 'big', name: 'Big', orchestratorPersonaId: 'orch', slots: rows }, { id: 'bignoorch', name: 'B', slots: rows }];
    const many = Array.from({ length: 32 }, (_, i) => ({ initialTask: `t${i}` }));
    const withOrch = authorizeTeamLaunch('c', 'big', 'p1', reqId(), {}, many);
    expect(withOrch.ok).toBe(true);
    if (withOrch.ok) expect(withOrch.value.slots.at(-1)!.slotId).toBe('orchestrator:orch');
    const without = authorizeTeamLaunch('c', 'bignoorch', 'p1', reqId(), {}, many);
    expect(without.ok).toBe(true);
    if (without.ok) expect(without.value.slots).toHaveLength(32);
  });
});

describe('launchTeam validation failures', () => {
  it('rejects unknown team, missing project, unknown project, unsupported host', async () => {
    expect(await launchTeam('nope')).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(await launchTeam('team1')).toMatchObject({ ok: false, code: 'INVALID' });
    expect(await launchTeam('team1', 'zzz')).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    h.projects = [{ id: 'p1', name: 'Proj', path: projectDir, hostId: 'other-host' }];
    expect(await launchTeam('team1', 'p1')).toMatchObject({ ok: false });
  });

  it('launches a bound SSH remote through the existing remote path', async () => {
    h.projects = [{ id: 'p1', name: 'Remote', path: projectDir, hostId: 'other-host', remote: { host: 'ssh-box' } }];
    const result = await launchTeam('team1', 'p1');
    expect(result.ok).toBe(true);
    expect(h.creates).toHaveLength(4);
    for (const create of h.creates) expect(create.remote).toMatchObject({ host: 'ssh-box' });
  });

  it('requires an orchestrator for durable coordination', async () => {
    h.teams = [{ id: 'noorch', name: 'N', slots: [{ personaId: 'w1' }] }];
    const result = await launchTeam('noorch', 'p1', {
      callerPrincipalId: 'c', launchRequestId: reqId(), coordinationMode: 'job-team',
      slots: [{ slotId: '0:w1:0', initialTask: 't' }]
    });
    expect(result).toMatchObject({ ok: false, code: 'NO_ORCHESTRATOR' });
  });

  it('validates structured request shape', async () => {
    const base = { callerPrincipalId: 'c', launchRequestId: reqId() };
    const ok = SLOT_IDS.map((slotId) => ({ slotId, initialTask: 'x' }));
    expect(await launchTeam('team1', 'p1', { ...base, callerPrincipalId: ' ', slots: ok })).toMatchObject({ ok: false, code: 'INVALID' });
    expect(await launchTeam('team1', 'p1', { ...base, slots: ok.slice(1) })).toMatchObject({ ok: false, message: 'structured slots do not match host-expanded Team slots' });
    expect(await launchTeam('team1', 'p1', { ...base, slots: [{ slotId: 'bad', initialTask: 'x' }, ...ok.slice(1)] }))
      .toMatchObject({ ok: false, message: 'structured slots do not match host-expanded Team slots' });
    expect(await launchTeam('team1', 'p1', { ...base, requirePreauthorization: true, slots: ok }))
      .toMatchObject({ ok: false, code: 'DENIED', message: 'structured slot is missing authorizationId' });
    expect(await launchTeam('team1', 'p1', { ...base, slots: [{ slotId: ok[0].slotId, initialTask: ' ' }, ...ok.slice(1)] }))
      .toMatchObject({ ok: false, message: 'invalid initial task' });
    expect(await launchTeam('team1', 'p1', { ...base, policy: { maxLaunches: 2 }, slots: ok }))
      .toMatchObject({ ok: false, code: 'RESOURCE_LIMIT' });
  });

  it('rejects duplicate automated skill ids before launch', async () => {
    h.teams[0] = { ...h.teams[0], transport: 'MODERN' };
    const slots = SLOT_IDS.map((slotId) => ({ slotId, initialTask: 'x' }));
    slots[0] = { ...slots[0], automatedSkillIds: ['zcc:built-in/test', 'zcc:built-in/test'] };
    expect(await launchTeam('team1', 'p1', { callerPrincipalId: 'c', launchRequestId: reqId(), slots }))
      .toMatchObject({ ok: false, code: 'INVALID', message: 'invalid initial task' });
  });
});

describe('launchTeam legacy (goal) path', () => {
  it('opens workers then the orchestrator under one cohort and replays idempotently', async () => {
    const result = await launchTeam('team1', 'p1', { goal: '  ship it  ' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.launched).toBe(4);
    expect(result.value.workerSessionIds).toHaveLength(3);
    expect(result.value.orchestratorSessionId).toBeTruthy();
    const cohorts = new Set(h.creates.map((c) => c.cohort?.cohortId));
    expect(cohorts.size).toBe(1);
    const [first] = h.creates;
    expect(first.cohort).toMatchObject({ role: 'worker', coordinationMode: 'autonomous-team', configuredProfile: 'claude' });
    expect(h.creates.at(-1).cohort.role).toBe('orchestrator');
    // second worker row has quantity 1 + custom label; quantity>1 rows are suffixed
    expect(h.creates.map((c) => c.title)).toContain('Second');
  });

  it('interactive launch without a goal keeps coordination interactive-team', async () => {
    const result = await launchTeam('team1', 'p1');
    expect(result.ok).toBe(true);
    expect(h.creates[0].cohort.coordinationMode).toBe('interactive-team');
  });

  it('refuses an unstructured CLI launch when any worker persona is unknown, naming the slot', async () => {
    h.personas = [persona('orch'), persona('w2')];
    const result = await launchTeam('team1', 'p1');
    expect(result).toMatchObject({ ok: false, code: 'TEAM_LAUNCH_FAILED' });
    if (!result.ok) expect(result.message).toContain('0:w1:0: unknown persona: w1');
    expect(h.creates).toHaveLength(0);
  });

  it('records an unknown standalone orchestrator as a failed slot when every worker resolves', async () => {
    h.personas = [persona('w1'), persona('w2')];
    const result = await launchTeam('team1', 'p1');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.failedSlots.map((s) => s.reason)).toContain('unknown persona: orch');
      expect(result.value.orchestratorSessionId).toBeUndefined();
    }
  });

  it('refuses a structured CLI launch when every worker persona is unresolved, before opening anything', async () => {
    h.personas = [persona('orch')];
    const slots = SLOT_IDS.map((slotId) => ({ slotId, initialTask: 'x' }));
    const result = await launchTeam('team1', 'p1', { callerPrincipalId: 'c', launchRequestId: reqId(), slots });
    expect(result).toMatchObject({ ok: false, code: 'TEAM_LAUNCH_FAILED' });
    if (!result.ok) expect(result.message).toContain('0:w1:0: unknown persona: w1');
    expect(h.creates).toHaveLength(0);
  });

  it('surfaces worker and orchestrator spawn failures', async () => {
    h.createImpl = () => { throw new Error('spawn boom'); };
    const result = await launchTeam('team1', 'p1');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.launched).toBe(0);
      expect(result.value.failedSlots.length).toBeGreaterThan(0);
    }
  });
});

describe('launchTeam throw hardening', () => {
  it('records one throwing worker as a failed slot and launches the rest', async () => {
    let n = 0;
    h.createImpl = (opts: any) => {
      n += 1;
      if (n === 2) throw new Error('worker two exploded');
      const session = { id: opts.preallocatedSessionId ?? opts.sessionId ?? `s${n}`, status: 'running', projectId: opts.projectId, cohort: opts.cohort };
      h.sessions.set(session.id, session);
      return session;
    };
    const result = await launchTeam('team1', 'p1', { goal: 'g' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.failedSlots).toHaveLength(1);
    expect(result.value.failedSlots[0]).toMatchObject({ slotId: '0:w1:1' });
    expect(result.value.launched).toBe(3);
    expect(result.value.orchestratorSessionId).toBeTruthy();
  });

  it('turns an orchestrator rejection before the spawn into a failed slot', async () => {
    // Only the orchestrator carries an opening prompt, so it is the seat that reaches admission.
    h.admit = () => { throw new Error(`/Users/someone/secret/path ${'z'.repeat(5000)}`); };
    const result = await launchTeam('team1', 'p1', { goal: 'g' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.failedSlots).toHaveLength(1);
    expect(result.value.failedSlots[0]).toMatchObject({ slotId: 'orchestrator:orch' });
    expect(result.value.failedSlots[0].reason.length).toBeLessThanOrEqual(500);
    expect(result.value.failedSlots[0].reason).not.toContain('/Users/');
    expect(result.value.launched).toBe(3);
    expect(result.value.orchestratorSessionId).toBeUndefined();
  });

  it('bounds an over-long reason and the joined failure message', async () => {
    h.createImpl = () => { throw new Error(`x${'y'.repeat(5000)}`); };
    const result = await launchTeam('team1', 'p1', { goal: 'g' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.failedSlots.length).toBeGreaterThan(0);
    for (const slot of result.value.failedSlots) expect(slot.reason.length).toBeLessThanOrEqual(500);
  });

  it('bounds the joined message of a structured launch that opens nothing', async () => {
    h.createImpl = () => { throw new Error(`x${'y'.repeat(5000)}`); };
    const result = await launchTeam('team1', 'p1', {
      callerPrincipalId: 'owner', launchRequestId: reqId(), coordinationMode: 'structured', jobContext: { objective: 'obj' },
      slots: SLOT_IDS.map((slotId) => ({ slotId, initialTask: `task ${slotId}` }))
    } as never);
    expect(result).toMatchObject({ ok: false, code: 'TEAM_LAUNCH_FAILED' });
    if (!result.ok) expect(result.message!.length).toBeLessThanOrEqual(2048);
  });

  describe('when the lifecycle write cannot complete', () => {
    afterEach(() => { vi.unstubAllGlobals(); delete process.env.ZCC_TEST_FAULT; });

    it('logs the ids of sessions that could not be confirmed closed', async () => {
      vi.stubGlobal('__ZCC_TEST_FAULTS__', true);
      process.env.ZCC_TEST_FAULT = 'launch-complete-throw';
      (h as { closeFails?: boolean }).closeFails = true;
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        await expect(launchTeam('team1', 'p1', { goal: 'g' })).rejects.toThrow('injected launch completion fault');
        expect(errorSpy.mock.calls.some((call) => String(call[0]).includes('survived cleanup') && String(call[0]).includes('could not confirm closed'))).toBe(true);
      } finally {
        delete (h as { closeFails?: boolean }).closeFails;
        errorSpy.mockRestore();
      }
    });

    it('closes every started session by id and surfaces the original error', async () => {
      vi.stubGlobal('__ZCC_TEST_FAULTS__', true);
      process.env.ZCC_TEST_FAULT = 'launch-complete-throw';
      await expect(launchTeam('team1', 'p1', { goal: 'g' })).rejects.toThrow('injected launch completion fault');
      expect(h.creates).toHaveLength(4);
      expect(new Set(h.closed)).toEqual(new Set(h.creates.map((c) => c.preallocatedSessionId ?? c.sessionId ?? [...h.sessions.keys()][h.creates.indexOf(c)])));
    });

    it('does not fire without the compile-time switch', async () => {
      process.env.ZCC_TEST_FAULT = 'launch-complete-throw';
      const result = await launchTeam('team1', 'p1', { goal: 'g' });
      expect(result.ok).toBe(true);
      expect(h.closed).toHaveLength(0);
    });
  });

  it('launchTeam stays consistent with authorizeTeamLaunch under a saved Squad maxConcurrent that fits the roster', async () => {
    h.teams[0].limits = { maxConcurrent: 4 };
    const result = await launchTeam('team1', 'p1', { goal: 'g' });
    expect(result.ok).toBe(true);
    expect(h.creates).toHaveLength(4);
  });

  it('keeps a completed launch alive when the post-completion read fails', async () => {
    (h as { readFails?: 'armed' | 'fire' }).readFails = 'armed';
    try {
      const result = await launchTeam('team1', 'p1', { goal: 'g' });
      expect(result.ok).toBe(true);
      expect(h.closed).toHaveLength(0);
    } finally {
      delete (h as { readFails?: 'armed' | 'fire' }).readFails;
    }
  });

  it('closeStartedSessionsById reports sessions that stay alive and tolerates close errors', async () => {
    h.sessions.set('live-1', { id: 'live-1', status: 'running', projectId: 'p1' });
    expect(await host.closeStartedSessionsById(['live-1', 'live-1', 'ghost'])).toEqual([]);
    expect(h.closed).toEqual(['live-1']);
  });
});

describe('launchTeam structured path', () => {
  const structuredReq = (extra: Record<string, unknown> = {}) => ({
    callerPrincipalId: 'owner',
    launchRequestId: reqId(),
    slots: SLOT_IDS.map((slotId) => ({ slotId, initialTask: `task ${slotId}` })),
    ...extra
  });

  it('fails TEAM_LAUNCH_FAILED when a structured launch opens nothing, and replays the stored failure', async () => {
    h.createImpl = () => { throw new Error('spawn boom'); };
    const req = structuredReq({ coordinationMode: 'structured', jobContext: { objective: 'obj' } });
    const first = await launchTeam('team1', 'p1', req as never);
    expect(first).toMatchObject({ ok: false, code: 'TEAM_LAUNCH_FAILED' });
    const replay = await launchTeam('team1', 'p1', req as never);
    expect(replay).toMatchObject({ ok: false, code: 'TEAM_LAUNCH_FAILED' });
  });

  it('rejects a reused request id with changed payload', async () => {
    const req = structuredReq();
    const firstRes = await launchTeam('team1', 'p1', req as never);
    expect(firstRes.ok).toBe(true);
    const changed = { ...req, slots: req.slots.map((s, i) => (i === 0 ? { ...s, initialTask: 'different' } : s)) };
    expect(await launchTeam('team1', 'p1', changed as never)).toMatchObject({ ok: false, code: 'CONFLICT' });
    // identical replay returns stored result
    const replay = await launchTeam('team1', 'p1', req as never);
    expect(replay.ok).toBe(true);
  });

  it('snapshots the Team orchestrator retention setting into the lifecycle record', async () => {
    h.teams[0].retainOrchestrator = true;
    const req = structuredReq();
    expect((await launchTeam('team1', 'p1', req as never)).ok).toBe(true);
    const record = () => (JSON.parse(readFileSync(join(h.root, 'team-lifecycle.json'), 'utf8')) as { records: TeamLifecycleRecord[] })
      .records.find((candidate) => candidate.launchRequestId === req.launchRequestId);
    expect(record()).toMatchObject({ retainOrchestrator: true });

    h.teams[0].retainOrchestrator = false;
    expect(record()).toMatchObject({ retainOrchestrator: true });
  });

  it('consumes preissued authorizations and rejects tampered / unknown ones', async () => {
    const callerPrincipalId = 'owner';
    const launchRequestId = reqId();
    const authorized = authorizeTeamLaunch(callerPrincipalId, 'team1', 'p1', launchRequestId, {}, tasks(), 'structured', 'adm');
    expect(authorized.ok).toBe(true);
    if (!authorized.ok) return;
    const slots = authorized.value.slots.map(({ slotId, initialTask, authorizationId }) => ({ slotId, initialTask, authorizationId }));
    const base = { callerPrincipalId, launchRequestId, requirePreauthorization: true, admissionDigest: 'adm', coordinationMode: 'structured' as const };

    const unknown = await launchTeam('team1', 'p1', { ...base, launchRequestId: reqId(), slots: slots.map((s) => ({ ...s, authorizationId: 'nope' })) } as never);
    expect(unknown).toMatchObject({ ok: false, code: 'DENIED', message: 'unknown authorization' });

    // task digest mismatch -> binding mismatch
    const tampered = await launchTeam('team1', 'p1', { ...base, slots: slots.map((s, i) => (i === 0 ? { ...s, initialTask: 'tampered' } : s)) } as never);
    expect(tampered).toMatchObject({ ok: false, code: 'DENIED', message: 'preissued authorization binding mismatch' });

    // a fresh authorization with the right digest launches
    const fresh = authorizeTeamLaunch(callerPrincipalId, 'team1', 'p1', launchRequestId + 'b', {}, tasks(), 'structured', 'adm');
    expect(fresh.ok).toBe(true);
    if (!fresh.ok) return;
    const freshSlots = fresh.value.slots.map(({ slotId, initialTask, authorizationId }) => ({ slotId, initialTask, authorizationId }));
    const launched = await launchTeam('team1', 'p1', { ...base, launchRequestId: launchRequestId + 'b', slots: freshSlots } as never);
    expect(launched.ok).toBe(true);
    if (launched.ok) expect(launched.value.launched).toBe(4);
    // replay after completion revokes + returns stored result
    const replay = await launchTeam('team1', 'p1', { ...base, launchRequestId: launchRequestId + 'b', slots: freshSlots } as never);
    expect(replay.ok).toBe(true);
  });

  it('rejects a preissued authorization whose deadline elapsed', async () => {
    const launchRequestId = reqId();
    const authorized = authorizeTeamLaunch('owner', 'team1', 'p1', launchRequestId, { deadlineMs: 1 }, tasks(), 'structured');
    expect(authorized.ok).toBe(true);
    if (!authorized.ok) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
    const slots = authorized.value.slots.map(({ slotId, initialTask, authorizationId }) => ({ slotId, initialTask, authorizationId }));
    const result = await launchTeam('team1', 'p1', {
      callerPrincipalId: 'owner', launchRequestId, requirePreauthorization: true, coordinationMode: 'structured',
      policy: { deadlineMs: 1 }, slots
    } as never);
    expect(result).toMatchObject({ ok: false, code: 'DEADLINE_EXCEEDED' });
  });

  it('routes recovery resume ids and extra args into the spawn request', async () => {
    const launchRequestId = reqId();
    const nativeRecovery = [
      { role: 'worker', slotId: '0:w1:0', personaId: 'w1', profileId: 'claude', nativeConversationId: 'native-1' },
      { role: 'orchestrator', slotId: 'orchestrator:orch', personaId: 'orch', profileId: 'claude', nativeConversationId: 'native-o' }
    ];
    const result = await launchTeam('team1', 'p1', {
      ...structuredReq({ launchRequestId }),
      slots: SLOT_IDS.map((slotId) => ({
        slotId, initialTask: `task ${slotId}`,
        ...(nativeRecovery.find((n) => n.slotId === slotId) ? { nativeRecovery: nativeRecovery.find((n) => n.slotId === slotId) } : {})
      }))
    } as never);
    expect(result.ok).toBe(true);
  });
});

describe('launchTeam non-claude recovery, orchestrator binding failure and orchestrator-less teams', () => {
  const NATIVE = '11111111-2222-4333-8444-555555555555';

  it('resumes codex native conversations for worker and orchestrator slots', async () => {
    h.personas = [persona('cxo', { baseProfile: 'codex' }), persona('cx', { baseProfile: 'codex' })];
    h.teams = [{ id: 'cxteam', name: 'CX', orchestratorPersonaId: 'cxo', slots: [{ personaId: 'cx' }] }];
    const launchRequestId = reqId();
    const nativeRecovery = [
      { role: 'worker', slotId: '0:cx:0', personaId: 'cx', profileId: 'codex', nativeConversationId: NATIVE },
      { role: 'orchestrator', slotId: 'orchestrator:cxo', personaId: 'cxo', profileId: 'codex', nativeConversationId: NATIVE }
    ];
    const authorized = authorizeTeamLaunch('owner', 'cxteam', 'p1', launchRequestId, {},
      [{ initialTask: 'w' }, { initialTask: 'o' }], 'structured', undefined, nativeRecovery as never);
    expect(authorized.ok).toBe(true);
    if (!authorized.ok) return;
    const result = await launchTeam('cxteam', 'p1', {
      callerPrincipalId: 'owner', launchRequestId, requirePreauthorization: true, coordinationMode: 'structured',
      slots: authorized.value.slots.map(({ slotId, initialTask, authorizationId, nativeRecovery: recovery }) => ({ slotId, initialTask, authorizationId, nativeRecovery: recovery }))
    } as never);
    expect(result.ok).toBe(true);
    expect(h.creates.map((c) => c.resumeSessionId)).toEqual([NATIVE, NATIVE]);
    expect(h.creates.every((c) => c.profile === 'codex-resume')).toBe(true);
  });

  it('gives resumed durable workers a resume-aware prompt while the fresh worker keeps the standby prompt', async () => {
    h.personas = [persona('cxo', { baseProfile: 'codex' }), persona('cx', { baseProfile: 'codex' }), persona('cx2', { baseProfile: 'codex' })];
    h.teams = [{ id: 'cxteam2', name: 'CX2', orchestratorPersonaId: 'cxo', slots: [{ personaId: 'cx' }, { personaId: 'cx2' }] }];
    const launchRequestId = reqId();
    const nativeRecovery = [{ role: 'worker', slotId: '0:cx:0', personaId: 'cx', profileId: 'codex', nativeConversationId: NATIVE }];
    const authorized = authorizeTeamLaunch('owner', 'cxteam2', 'p1', launchRequestId, {},
      [{ initialTask: 'w' }, { initialTask: 'w2' }, { initialTask: 'o' }], 'structured', undefined, nativeRecovery as never);
    expect(authorized.ok).toBe(true);
    if (!authorized.ok) return;
    const result = await launchTeam('cxteam2', 'p1', {
      callerPrincipalId: 'owner', launchRequestId, requirePreauthorization: true, coordinationMode: 'structured',
      slots: authorized.value.slots.map(({ slotId, initialTask, authorizationId, nativeRecovery: recovery }) => ({ slotId, initialTask, authorizationId, nativeRecovery: recovery }))
    } as never);
    expect(result.ok).toBe(true);
    const resumed = h.creates.find((c) => c.cohort?.slotId === '0:cx:0');
    const fresh = h.creates.find((c) => c.cohort?.slotId === '1:cx2:0');
    expect(resumed.resumeSessionId).toBe(NATIVE);
    expect((resumed.extraArgs ?? []).join('\n')).toContain('Recovery resume: this worker reopened its own native session for slot `0:cx:0`');
    expect(fresh.resumeSessionId).toBeUndefined();
    expect((fresh.extraArgs ?? []).join('\n')).toContain('Team worker standby.');
    expect((fresh.extraArgs ?? []).join('\n')).not.toContain('Recovery resume');
  });

  it('fails an orchestrator whose adapter cannot bind the initial task', async () => {
    h.personas = [persona('orch', { baseProfile: 'shell' }), persona('w1'), persona('w2')];
    const slots = SLOT_IDS.map((slotId) => ({ slotId, initialTask: `t ${slotId}` }));
    const partial = await launchTeam('team1', 'p1', { callerPrincipalId: 'owner', launchRequestId: reqId(), slots } as never);
    expect(partial.ok).toBe(true);
    if (partial.ok) {
      expect(partial.value.orchestratorSessionId).toBeUndefined();
      expect(partial.value.failedSlots.map((s) => s.reason).join()).toContain('cannot bind initial task');
    }
    const durable = await launchTeam('team1', 'p1', { callerPrincipalId: 'owner', launchRequestId: reqId(), coordinationMode: 'structured', slots } as never);
    // #675: a durable launch whose orchestrator harness has no execution tools is now refused
    // by the seat preflight before any seat spawns (it used to fail later, at task binding).
    expect(durable).toMatchObject({ ok: false, code: 'UNSUPPORTED' });
    expect(durable.ok ? '' : durable.message).toMatch(/execution tools/i);
  });

  it('launches an orchestrator-less team and skips the orchestrator step', async () => {
    h.teams = [{ id: 'flat', name: 'Flat', slots: [{ personaId: 'w1' }] }];
    const result = await launchTeam('flat', 'p1');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.orchestratorSessionId).toBeUndefined();
      expect(result.value.launched).toBe(1);
    }
  });

  it('flags a team whose declared orchestrator persona vanished', async () => {
    h.personas = [persona('w1'), persona('w2')];
    const result = await launchTeam('team1', 'p1', {
      callerPrincipalId: 'owner', launchRequestId: reqId(), coordinationMode: 'structured',
      slots: SLOT_IDS.map((slotId) => ({ slotId, initialTask: 't' }))
    } as never);
    expect(result).toMatchObject({ ok: false, code: 'NO_ORCHESTRATOR' });
  });
});

describe('launchTeam Modern structured path', () => {
  const HOST_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const readyRuntime = (): SquadRuntimePreflightResult => ({
    ready: true, hostId: HOST_ID, policyInventoryReady: true,
    nativeToolPolicyRequired: false, nativeToolPolicyWired: true,
    providers: [{ providerId: 'claude-code', available: true }, { providerId: 'acp-opencode', available: true }]
  });
  const correlationKey = ({ bindingId, projectId, generation }: SquadMemberControlRequest) =>
    JSON.stringify([bindingId, projectId, generation]);
  const statusFor = (request: SquadMemberControlRequest): SquadMemberStatus => ({
    bindingId: request.bindingId, projectId: request.projectId, generation: request.generation,
    live: !h.modernStopped.has(correlationKey(request)),
    status: h.modernStopped.has(correlationKey(request)) ? 'stopped' : 'idle',
    hostOnline: true, providerStarted: true, eventSequence: 0, updatedAt: Date.now()
  });
  const lifecycle = (launchRequestId: string): TeamLifecycleRecord => {
    const state = JSON.parse(readFileSync(join(h.root, 'team-lifecycle.json'), 'utf8')) as { records: TeamLifecycleRecord[] };
    const record = state.records.find((candidate) => candidate.launchRequestId === launchRequestId);
    expect(record).toBeDefined();
    return record!;
  };
  const structuredReq = () => ({
    callerPrincipalId: `modern-owner-${seq}`,
    launchRequestId: reqId(),
    coordinationMode: 'structured' as const,
    slots: SLOT_IDS.map((slotId) => ({ slotId, initialTask: `task ${slotId}` }))
  });

  beforeEach(() => {
    h.teams[0].transport = 'MODERN';
    h.personas = [persona('orch'), persona('w1'), persona('w2')];
    h.modernMembers.clear();
    h.modernStopped.clear();
    h.runtime.preflightSquadRuntime.mockReset().mockResolvedValue(readyRuntime());
    h.runtime.createSquadMember.mockReset().mockImplementation(async (request) => {
      h.modernMembers.set(request.bindingId, request);
      return { threadId: request.bindingId };
    });
    h.runtime.activateSquadMember.mockReset().mockImplementation(async request => {
      return { threadId: request.bindingId };
    });
    h.runtime.getSquadMemberStatus.mockReset().mockImplementation(async (request) => statusFor(request));
    h.runtime.isSquadMemberLive.mockReset().mockImplementation(async (bindingId, projectId, generation) =>
      statusFor({ bindingId, projectId, generation }).live);
    h.runtime.deliverSquadMember.mockReset().mockImplementation(async request => ({
      bindingId: request.bindingId, projectId: request.projectId, generation: request.generation,
      assignmentId: request.assignmentId, idempotencyKey: request.idempotencyKey, state: 'accepted'
    }));
    h.runtime.completeSquadMemberDelivery.mockReset().mockImplementation(async request => ({ ...request, state: 'completed' }));
    h.runtime.resumeSquadMember.mockReset().mockImplementation(async request => ({
      bindingId: request.bindingId, projectId: request.projectId, generation: request.newGeneration, providerThreadId: request.expectedProviderThreadId
    }));
    h.runtime.stopSquadMember.mockReset().mockImplementation(async (bindingId, projectId, generation) => {
      const member = h.modernMembers.get(bindingId);
      if (!member || member.projectId !== projectId || member.generation !== generation) return false;
      h.modernStopped.add(correlationKey({ bindingId, projectId, generation }));
      return true;
    });
  });

  it('passes a persona reasoning effort to its Modern squad seats and leaves other seats unset (#584)', async () => {
    h.personas[1] = persona('w1', { reasoningLevel: 'high' });
    const req = structuredReq();
    const result = await launchTeam('team1', 'p1', req);
    expect(result).toMatchObject({ ok: true, value: { failedSlots: [] } });
    if (!result.ok) return;
    const creates = h.runtime.createSquadMember.mock.calls.map(([request]) => request);
    const effortBySlot = new Map(result.value.workers.map((worker) => [worker.slotId,
      creates.find((request) => request.bindingId === worker.sessionId)?.reasoningLevel]));
    // Both seats of the persona that sets an effort carry it; the seats of the personas that do not stay unset.
    expect(effortBySlot.get('0:w1:0')).toBe('high');
    expect(effortBySlot.get('0:w1:1')).toBe('high');
    expect(effortBySlot.get('1:w2:0')).toBeUndefined();
    expect(creates.find((request) => request.role === 'orchestrator')?.reasoningLevel).toBeUndefined();
    // The effort is also recorded in the durable persona snapshot, so a resumed seat keeps it.
    const record = lifecycle(req.launchRequestId);
    const snapshotEffort = (slotId: string) => record.workers.find((worker) => worker.slotId === slotId)?.modernContext?.personaSnapshot.reasoningLevel;
    expect(snapshotEffort('0:w1:0')).toBe('high');
    expect(snapshotEffort('0:w1:1')).toBe('high');
    expect(snapshotEffort('1:w2:0')).toBeUndefined();
  });

  it('passes a persona reasoning effort to a non-Claude Modern seat whose provider declares it (#584)', async () => {
    h.personas[1] = persona('w1', { baseProfile: 'opencode', reasoningLevel: 'high' });
    const req = structuredReq();
    const result = await launchTeam('team1', 'p1', req);
    expect(result).toMatchObject({ ok: true, value: { failedSlots: [] } });
    const creates = h.runtime.createSquadMember.mock.calls.map(([request]) => request);
    const opencode = creates.filter((request) => request.providerId === 'acp-opencode');
    expect(opencode.length).toBeGreaterThan(0);
    expect(opencode.every((request) => request.reasoningLevel === 'high')).toBe(true);
    expect(creates.filter((request) => request.providerId === 'claude-code').every((request) => request.reasoningLevel === undefined)).toBe(true);
  });

  it.each([
    ['claude', 'claude-code'],
    ['opencode', 'acp-opencode']
  ])('launches pinned %s workers before orchestrator with canonical provider and replays without ACP creates', async (profile, providerId) => {
    h.personas[2] = persona('w2', { baseProfile: profile });
    const req = structuredReq();
    // Check durable create intent at the external-call boundary, not only after success.
    h.runtime.createSquadMember.mockImplementation(async (request) => {
      const record = lifecycle(req.launchRequestId);
      const worker = record.workers.find((candidate) => candidate.threadId === request.bindingId);
      expect(worker).toMatchObject({
        transport: 'MODERN', bindingState: 'CREATING', generation: request.generation,
        process: 'spawning', capacityReleased: false, projectId: 'p1'
      });
      expect(record.capacity!.launched).toBeGreaterThanOrEqual(record.workers.length);
      h.modernMembers.set(request.bindingId, request);
      return { threadId: request.bindingId };
    });
    h.runtime.activateSquadMember.mockImplementation(async request => {
      expect(lifecycle(req.launchRequestId).workers.find(worker => worker.threadId === request.bindingId))
        .toMatchObject({ bindingState: 'BOUND', process: 'running', capacityReleased: false, generation: request.generation });
      return { threadId: request.bindingId };
    });

    const result = await launchTeam('team1', 'p1', req);
    expect(result).toMatchObject({ ok: true, value: { launched: 4, failedSlots: [] } });
    if (!result.ok) return;
    const creates = h.runtime.createSquadMember.mock.calls.map(([request]) => request);
    expect(h.runtime.activateSquadMember.mock.calls.map(([request]) => request)).toEqual(creates);
    expect(creates.map((request) => request.role)).toEqual(['worker', 'worker', 'worker', 'orchestrator']);
    expect(creates.map((request) => request.providerId)).toEqual(['claude-code', 'claude-code', providerId, 'claude-code']);
    expect(new Set(creates.map((request) => request.bindingId)).size).toBe(4);
    expect(result.value.workerSessionIds).toEqual(creates.slice(0, 3).map((request) => request.bindingId));
    expect(result.value.orchestratorSessionId).toBe(creates[3].bindingId);
    expect(result.value.workers.map((worker) => worker.slotId)).toEqual(SLOT_IDS);
    expect(result.value.workers.map((worker) => worker.sessionId)).toEqual(creates.map((request) => request.bindingId));
    for (const request of creates) {
      expect(request).toMatchObject({
        teamId: 'team1', projectId: 'p1', hostId: HOST_ID, cohortId: result.value.cohortId,
        generation: 1, worktreePath: projectDir, prompt: expect.any(String)
      });
      expect(request.prompt.trim()).not.toBe('');
      expect(request.model).toBeUndefined();
      expect(request.permissionMode).toBe('accept-edits');
    }
    const preflights = h.runtime.preflightSquadRuntime.mock.calls.map(([request]) => request);
    expect(preflights.length).toBeGreaterThan(0);
    expect(new Set(preflights.flatMap((request) => request.providerIds))).toEqual(new Set(['claude-code', providerId]));
    expect(preflights.flatMap((request) => request.selections.map(selection => selection.permissionMode)))
      .toEqual(['accept-edits', 'accept-edits', 'accept-edits', 'accept-edits']);
    expect(Math.max(...h.runtime.preflightSquadRuntime.mock.invocationCallOrder))
      .toBeLessThan(h.runtime.createSquadMember.mock.invocationCallOrder[0]);
    const record = lifecycle(req.launchRequestId);
    expect(record.state).toBe('active');
    expect(record.workers).toHaveLength(4);
    for (const [index, worker] of record.workers.entries()) {
      expect(worker).toMatchObject({
        slotId: SLOT_IDS[index], sessionId: creates[index].bindingId, threadId: creates[index].bindingId,
        transport: 'MODERN', generation: 1, bindingState: 'BOUND', process: 'running', capacityReleased: false,
        modernContext: { role: creates[index].role, providerId: creates[index].providerId, worktreePath: projectDir, hostId: HOST_ID }
      });
    }

    expect(await launchTeam('team1', 'p1', req)).toEqual(result);
    expect(h.runtime.createSquadMember).toHaveBeenCalledTimes(4);
    expect(h.runtime.stopSquadMember).not.toHaveBeenCalled();
    expect(h.creates).toEqual([]);
  });

  it('passes each modern task slot automated skill selection to its runtime request', async () => {
    const automatedSkillIds = ['zcc:built-in/test'];
    const req = structuredReq();
    req.slots[1] = { ...req.slots[1], automatedSkillIds };
    expect((await launchTeam('team1', 'p1', req)).ok).toBe(true);
    const created = h.runtime.createSquadMember.mock.calls.map(([request]) => request);
    expect(created[1].automatedSkillIds).toEqual(automatedSkillIds);
    expect(created.filter((_, index) => index !== 1).every((request) => request.automatedSkillIds === undefined)).toBe(true);
  });

  it('carries the resolved persona skill allowlist on the modern runtime request', async () => {
    h.personas = [persona('orch'), persona('w1', { skills: ['ext:fmt'] }), persona('w2', { skills: [] })];
    expect((await launchTeam('team1', 'p1', structuredReq())).ok).toBe(true);
    const created = h.runtime.createSquadMember.mock.calls.map(([request]) => request);
    const w1 = created.filter((request) => request.role === 'worker' && request.allowedSkillNames?.includes('ext:fmt'));
    expect(w1.length).toBeGreaterThan(0);
    // The empty persona list is restricted (defined), not unset.
    expect(created.some((request) => Array.isArray(request.allowedSkillNames) && request.allowedSkillNames.length === 0)).toBe(true);
    // The unrestricted orchestrator carries no allowlist.
    expect(created.some((request) => request.allowedSkillNames === undefined)).toBe(true);
  });

  it('leanWorkers: unset-skills workers get only zcc-inbox; explicit skills and the orchestrator are unaffected', async () => {
    h.personas = [persona('orch'), persona('w1'), persona('w2', { skills: ['ext:fmt'] })];
    h.teams[0] = { ...h.teams[0], leanWorkers: true };
    expect((await launchTeam('team1', 'p1', structuredReq())).ok).toBe(true);
    const created = h.runtime.createSquadMember.mock.calls.map(([request]) => request);
    const names = (request: any): string[] => [...(request.allowedSkillNames ?? []), ...(request.automatedSkillIds ?? []).map((id: string) => id.slice(id.lastIndexOf('/') + 1))];
    const orch = created.filter((request) => request.role === 'orchestrator');
    expect(orch.length).toBeGreaterThan(0);
    expect(orch.every((request) => request.allowedSkillNames === undefined && request.automatedSkillIds === undefined)).toBe(true);
    const workers = created.filter((request) => request.role === 'worker');
    // Restricted never widens: an automated member's injected-skill default is none, so the
    // lean/explicit allowlist narrows that baseline and adds no catalog ids (incl. zcc-inbox).
    expect(workers.every((request) => Array.isArray(request.allowedSkillNames))).toBe(true);
    expect(workers.every((request) => Array.isArray(request.automatedSkillIds) && request.automatedSkillIds.length === 0)).toBe(true);
    expect(workers.some((request) => request.allowedSkillNames.length === 0)).toBe(true);
    expect(workers.some((request) => request.allowedSkillNames.includes('ext:fmt'))).toBe(true);
    expect(names(workers[0]).every((name: string) => name !== 'review')).toBe(true);
  });

  it.each([
    [null, 'codex', 'codex'],
    ['acp-opencode', 'codex', 'acp-opencode'],
    [null, 'unmapped-plugin', 'claude-code']
  ] as const)('uses Thread defaults for neutral members (%s, %s) and keeps explicit pins', async (projectDefault, globalDefault, providerId) => {
    delete h.teams[0].transport;
    h.config.squadDefaultTransport = 'MODERN';
    h.config.defaultThreadProviderId = globalDefault;
    h.projects[0].defaultThreadProviderId = projectDefault;
    h.personas[1] = persona('w1', { baseProfile: undefined });
    const result = await launchTeam('team1', 'p1', structuredReq());
    expect(result).toMatchObject({ ok: true });
    const members = h.runtime.createSquadMember.mock.calls.map(([request]) => request);
    expect(members.map(member => member.providerId)).toEqual([providerId, providerId, 'claude-code', 'claude-code']);
    expect(members[0].prompt).toContain('end this turn immediately without calling tools');
    expect(h.creates).toEqual([]);
  });

  it.each(['runtime', 'provider'] as const)('refuses %s preflight for every slot before any ACP create or PTY', async (refusal) => {
    h.personas[2] = persona('w2', { baseProfile: 'opencode' });
    const req = structuredReq();
    h.runtime.preflightSquadRuntime.mockImplementation(async () => {
      expect(h.runtime.createSquadMember).not.toHaveBeenCalled();
      expect(h.creates).toEqual([]);
      return {
        ...readyRuntime(), ready: refusal === 'provider', reason: 'Modern runtime preflight refused',
        providers: refusal === 'runtime' ? readyRuntime().providers
          : [{ providerId: 'claude-code', available: true }, { providerId: 'acp-opencode', available: false, reason: 'provider unavailable' }]
      };
    });

    expect((await launchTeam('team1', 'p1', req)).ok).toBe(false);
    expect(h.runtime.preflightSquadRuntime).toHaveBeenCalled();
    for (const [request] of h.runtime.preflightSquadRuntime.mock.calls) {
      expect(request.projectId).toBe('p1');
      expect(new Set(request.providerIds)).toEqual(new Set(['claude-code', 'acp-opencode']));
    }
    expect(h.runtime.createSquadMember).not.toHaveBeenCalled();
    expect(h.runtime.stopSquadMember).not.toHaveBeenCalled();
    expect(h.creates).toEqual([]);
  });

  it('retains uncertain reservation and capacity after create receipt loss without blind recreation', async () => {
    const req = structuredReq();
    h.runtime.createSquadMember.mockRejectedValue(new Error('create receipt lost'));
    h.runtime.getSquadMemberStatus.mockRejectedValue(new Error('runtime status unavailable'));
    h.runtime.isSquadMemberLive.mockResolvedValue(false);
    h.runtime.stopSquadMember.mockResolvedValue(false);

    expect((await launchTeam('team1', 'p1', req)).ok).toBe(false);
    expect(h.runtime.createSquadMember).toHaveBeenCalled();
    const creates = h.runtime.createSquadMember.mock.calls.map(([request]) => request);
    const lost = creates[0];
    const record = lifecycle(req.launchRequestId);
    const worker = record.workers.find((candidate) => candidate.threadId === lost.bindingId);
    expect(worker).toMatchObject({
      transport: 'MODERN', generation: lost.generation, bindingState: 'UNCERTAIN',
      process: 'spawning', capacityReleased: false, threadId: lost.bindingId
    });
    expect(record.capacity!.launched).toBeGreaterThan(0);

    expect((await launchTeam('team1', 'p1', req)).ok).toBe(false);
    expect(h.runtime.createSquadMember).toHaveBeenCalledTimes(creates.length);
    expect(new Set(creates.map((request) => request.bindingId)).size).toBe(creates.length);
    const replay = lifecycle(req.launchRequestId);
    expect(replay.capacity).toEqual(record.capacity);
    expect(replay.workers.find((candidate) => candidate.slotId === worker!.slotId)).toEqual(worker);
    expect(h.creates).toEqual([]);
  });

  it('releases the reserved slot and surfaces the refusal when dispatch admission refuses the member start', async () => {
    const req = structuredReq();
    h.runtime.createSquadMember.mockRejectedValue(new Error(`${SQUAD_START_REFUSED_PREFIX} (dispatch_rejected): squads paused`));
    const result = await launchTeam('team1', 'p1', req);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).toContain('squads paused');
    const refused = h.runtime.createSquadMember.mock.calls[0]![0];
    const worker = lifecycle(req.launchRequestId).workers.find((candidate) => candidate.threadId === refused.bindingId);
    expect(worker?.bindingState).not.toBe('UNCERTAIN');
    expect(worker?.capacityReleased).toBe(true);
    expect(h.runtime.activateSquadMember).not.toHaveBeenCalled();
    expect(h.runtime.stopSquadMember).not.toHaveBeenCalled();
    expect(h.creates).toEqual([]);
  });

  it('fences cancellation during create, closes late-bound thread and never restores authority', async () => {
    const req = structuredReq();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    h.runtime.createSquadMember.mockImplementationOnce(async (request) => {
      await gate;
      h.modernMembers.set(request.bindingId, request);
      return { threadId: request.bindingId };
    });
    h.runtime.getSquadMemberStatus.mockImplementation(async (request) => h.modernMembers.has(request.bindingId)
      ? statusFor(request)
      : { ...statusFor(request), live: false, status: 'unknown', providerStarted: false });
    const launching = launchTeam('team1', 'p1', req);
    try {
      await vi.waitFor(() => expect(h.runtime.createSquadMember).toHaveBeenCalledTimes(1));
      const [created] = h.runtime.createSquadMember.mock.calls[0];
      const before = lifecycle(req.launchRequestId);
      expect(before.workers.find((worker) => worker.threadId === created.bindingId))
        .toMatchObject({ bindingState: 'CREATING', generation: created.generation, capacityReleased: false });

      expect((await host.cancelTeamLaunch(req.callerPrincipalId, req.launchRequestId)).ok).toBe(true);
      const canceled = lifecycle(req.launchRequestId);
      expect(canceled.state).not.toBe('active');
      expect(canceled.workers.find((worker) => worker.threadId === created.bindingId))
        .toMatchObject({ bindingState: 'UNCERTAIN', capacityReleased: false });
      release();

      expect((await launching).ok).toBe(false);
      expect(h.runtime.stopSquadMember).toHaveBeenCalledWith(created.bindingId, 'p1', created.generation);
      expect(h.modernStopped.has(correlationKey(created))).toBe(true);
      const settled = lifecycle(req.launchRequestId);
      expect(settled.state).toBe('canceled');
      expect(settled.workers.find((worker) => worker.threadId === created.bindingId)).toMatchObject({
        bindingState: 'TERMINAL', process: 'canceled', generation: created.generation, capacityReleased: true
      });
      expect(settled.workers.some((worker) => worker.bindingState === 'BOUND')).toBe(false);
      expect(h.runtime.activateSquadMember).not.toHaveBeenCalled();
      expect((await launchTeam('team1', 'p1', req)).ok).toBe(false);
      expect(h.runtime.createSquadMember).toHaveBeenCalledTimes(1);
      expect(lifecycle(req.launchRequestId).state).toBe('canceled');
      expect(h.creates).toEqual([]);
    } finally {
      release();
      await launching;
    }
  });

  it.each(['prepared', 'unavailable'])('keeps a new binding authorized during a %s status poll until activation settles', async mode => {
    const req = structuredReq();
    h.runtime.getSquadMemberStatus.mockImplementation(async request => {
      if (mode === 'unavailable') throw new Error('runtime starting');
      return { ...statusFor(request), status: 'idle', live: false, providerStarted: false };
    });
    let first: string | undefined;
    h.afterModernAck = async (_recordId, slotId, acknowledged) => {
      if (first || !acknowledged) return;
      first = slotId;
      await host.reconcileModernMembers();
    };
    expect((await launchTeam('team1', 'p1', req)).ok).toBe(true);
    const worker = () => lifecycle(req.launchRequestId).workers.find(candidate => candidate.slotId === first);
    expect(worker()).toMatchObject({ bindingState: 'BOUND', capacityReleased: false });
    await host.reconcileModernMembers();
    expect(worker()).toMatchObject({ bindingState: 'UNCERTAIN', capacityReleased: false });
  });

  it('stops a member canceled between acknowledge and activate without activating or releasing capacity early', async () => {
    const req = structuredReq();
    let canceledThread: string | undefined;
    h.afterModernAck = async (_recordId, slotId, acknowledged) => {
      if (canceledThread || !acknowledged) return;
      canceledThread = lifecycle(req.launchRequestId).workers.find(worker => worker.slotId === slotId)!.threadId;
      expect((await host.cancelTeamLaunch(req.callerPrincipalId, req.launchRequestId)).ok).toBe(true);
    };

    const result = await launchTeam('team1', 'p1', req);
    expect(result.ok).toBe(false);
    expect(canceledThread).toBeDefined();
    const created = h.runtime.createSquadMember.mock.calls.map(([request]) => request).find(request => request.bindingId === canceledThread)!;
    expect(h.runtime.activateSquadMember).not.toHaveBeenCalled();
    expect(h.runtime.stopSquadMember).toHaveBeenCalledWith(canceledThread, 'p1', created.generation);
    expect(h.modernStopped.has(correlationKey(created))).toBe(true);
    const settled = lifecycle(req.launchRequestId);
    expect(settled.state).toBe('canceled');
    // Capacity released only by exact terminal runtime evidence (reconcile), not by the skip.
    expect(settled.workers.find(worker => worker.threadId === canceledThread)).toMatchObject({
      bindingState: 'TERMINAL', process: 'canceled', capacityReleased: true
    });
    expect(h.creates).toEqual([]);
  });

  it('keeps capacity held when the post-acknowledge stop cannot prove the member stopped', async () => {
    const req = structuredReq();
    let canceledThread: string | undefined;
    h.runtime.stopSquadMember.mockResolvedValue(false);
    h.runtime.getSquadMemberStatus.mockRejectedValue(new Error('runtime status unavailable'));
    h.runtime.isSquadMemberLive.mockResolvedValue(true);
    h.afterModernAck = async (_recordId, slotId, acknowledged) => {
      if (canceledThread || !acknowledged) return;
      canceledThread = lifecycle(req.launchRequestId).workers.find(worker => worker.slotId === slotId)!.threadId;
      await host.cancelTeamLaunch(req.callerPrincipalId, req.launchRequestId);
    };

    expect((await launchTeam('team1', 'p1', req)).ok).toBe(false);
    expect(h.runtime.activateSquadMember).not.toHaveBeenCalled();
    const settled = lifecycle(req.launchRequestId);
    expect(settled.state).toBe('cancel-pending');
    expect(settled.workers.find(worker => worker.threadId === canceledThread)).toMatchObject({ capacityReleased: false });
  });

  describe('Modern native resume', () => {
    // Unique per test: a live binding in an earlier record legitimately blocks reuse of its thread.
    const threadIds = new Map<string, string>();
    const threadIdFor = (index: number) => {
      const key = `${seq}:${index}`;
      if (!threadIds.has(key)) threadIds.set(key, `${String(seq).padStart(8, '0')}-0000-4000-8000-00000000000${index}`);
      return threadIds.get(key)!;
    };
    const snapshotFor = (slotId: string, index: number, patch: Record<string, unknown> = {}) => {
      const threadId = threadIdFor(index);
      return {
        role: slotId.startsWith('orchestrator:') ? 'orchestrator' : 'worker',
        slotId, personaId: slotId.startsWith('orchestrator:') ? 'orch' : slotId.split(':')[1], profileId: 'claude',
        nativeConversationId: `provider-${index}`, transport: 'MODERN', threadId, generation: 1,
        providerThreadId: `provider-${index}`, providerId: 'claude-code', hostId: HOST_ID, environmentPath: projectDir, ...patch
      };
    };
    const resumeReq = (patch: (snapshot: any, index: number) => Record<string, unknown> = () => ({})) => {
      const req = structuredReq();
      return { ...req, slots: req.slots.map((slot, index) => ({ ...slot, nativeRecovery: snapshotFor(slot.slotId, index, patch(slot, index)) })) };
    };

    it('resumes every slot on its stored binding at generation+1 without create/activate or CLI spawn', async () => {
      const req = resumeReq();
      const result = await launchTeam('team1', 'p1', req as never);
      expect(result).toMatchObject({ ok: true, value: { launched: 4, failedSlots: [] } });
      expect(h.runtime.createSquadMember).not.toHaveBeenCalled();
      expect(h.runtime.activateSquadMember).not.toHaveBeenCalled();
      expect(h.creates).toEqual([]);
      const resumes = h.runtime.resumeSquadMember.mock.calls.map(([request]) => request);
      expect(resumes).toHaveLength(4);
      for (const [index, request] of resumes.entries()) {
        expect(request).toEqual({ bindingId: threadIdFor(index), projectId: 'p1',
          expectedGeneration: 1, newGeneration: 2, expectedProviderThreadId: `provider-${index}` });
      }
      const deliveries = h.runtime.deliverSquadMember.mock.calls.map(([request]) => request);
      expect(deliveries.map(request => request.generation)).toEqual([2, 2, 2, 2]);
      expect(new Set(deliveries.map(request => request.idempotencyKey)).size).toBe(4);
      expect(deliveries.every(request => request.message.includes('task') || request.message.length > 0)).toBe(true);
      const record = lifecycle(req.launchRequestId);
      expect(record.state).toBe('active');
      for (const worker of record.workers) {
        expect(worker).toMatchObject({ transport: 'MODERN', generation: 2, bindingState: 'BOUND', process: 'running', capacityReleased: false });
        expect(worker.threadId).toMatch(/^\d{8}-0000-4000-8000-00000000000\d$/);
      }
      // resume ordered before its own prompt delivery
      expect(h.runtime.resumeSquadMember.mock.invocationCallOrder[0]).toBeLessThan(h.runtime.deliverSquadMember.mock.invocationCallOrder[0]);
    });

    it('refreshes the execution recovery snapshot to the resumed generation at acknowledge time', async () => {
      const execution = (await h.squadOpts.store.claim({
        callerPrincipalId: `exec-owner-${seq}`, projectId: 'p1', teamId: 'team1', jobTitle: 'Work', requestDigest: `digest-resume-${seq}`,
        launchRequestId: `exec-resume-${seq}`, resolvedModels: [], request: { version: 1, slots: [{ initialTask: 'Work' }], resolvedModels: [] }
      })).record as { id: string };
      h.runtime.getSquadMemberStatus.mockImplementation(async request => ({
        ...statusFor(request), providerThreadId: `provider-${[0, 1, 2, 3].findIndex(i => threadIdFor(i) === request.bindingId)}`, sessionRestorable: true
      }));
      const req = { ...resumeReq(), executionId: execution.id };
      const result = await launchTeam('team1', 'p1', req as never);
      expect(result).toMatchObject({ ok: true, value: { launched: 4 } });
      const record = await h.squadOpts.store.getInProject('p1', execution.id);
      const snapshots = (record?.nativeRecoverySnapshots ?? []).filter((snapshot: any) => snapshot.transport === 'MODERN');
      expect(snapshots.length).toBeGreaterThan(0);
      expect(snapshots.every((snapshot: any) => snapshot.generation === 2)).toBe(true);
    });

    it.each([
      ['provider drift', { providerId: 'acp-opencode' }],
      ['host drift', { hostId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }],
      ['worktree drift', { environmentPath: '/somewhere/else' }],
      ['CLI transport snapshot', { transport: 'CLI' }],
      ['wrong persona', { personaId: 'nobody' }]
    ])('fails closed before any runtime mutation on %s', async (_name, patch) => {
      const result = await launchTeam('team1', 'p1', resumeReq((_slot, index) => index === 0 ? patch : {}) as never);
      expect(result).toMatchObject({ ok: false, code: 'UNSUPPORTED', message: expect.stringMatching(/no restorable native session/) });
      expect(h.runtime.resumeSquadMember).not.toHaveBeenCalled();
      expect(h.runtime.createSquadMember).not.toHaveBeenCalled();
      expect(h.runtime.deliverSquadMember).not.toHaveBeenCalled();
    });

    it('fails closed, stops the thread and terminalizes the worker when the runtime resume is refused', async () => {
      const req = resumeReq();
      h.runtime.resumeSquadMember.mockRejectedValue(new Error('NOT_RESUMABLE: nope'));
      const result = await launchTeam('team1', 'p1', req as never);
      expect(h.runtime.createSquadMember).not.toHaveBeenCalled();
      expect(h.runtime.activateSquadMember).not.toHaveBeenCalled();
      expect(h.runtime.deliverSquadMember).not.toHaveBeenCalled();
      expect(h.runtime.stopSquadMember).toHaveBeenCalled();
      expect(result.ok && result.value.launched).not.toBe(4);
      const record = lifecycle(req.launchRequestId);
      expect(record.workers.some(worker => worker.bindingState === 'BOUND')).toBe(false);
    });

    it('fails closed when the resume prompt is rejected under the new generation', async () => {
      h.runtime.deliverSquadMember.mockResolvedValue({ bindingId: 'x', projectId: 'p1', generation: 2, assignmentId: 'a', idempotencyKey: 'k', state: 'rejected', reason: 'stale' } as never);
      const req = resumeReq();
      const result = await launchTeam('team1', 'p1', req as never);
      expect(result.ok && result.value.launched).not.toBe(4);
      expect(h.runtime.stopSquadMember).toHaveBeenCalled();
      expect(h.runtime.createSquadMember).not.toHaveBeenCalled();
    });

    it('does not resume when the retained worktree is missing', async () => {
      const req = resumeReq((_slot, _index) => ({ environmentPath: join(h.root, 'gone') }));
      expect(await launchTeam('team1', 'p1', req as never)).toMatchObject({ ok: false, code: 'UNSUPPORTED' });
      expect(h.runtime.resumeSquadMember).not.toHaveBeenCalled();
    });

    it('fails closed when only some slots carry a native snapshot', async () => {
      const req = resumeReq();
      const partial = { ...req, slots: req.slots.map((slot, index) => index === 1 ? { slotId: slot.slotId, initialTask: slot.initialTask } : slot) };
      expect(await launchTeam('team1', 'p1', partial as never)).toMatchObject({
        ok: false, code: 'UNSUPPORTED', message: expect.stringMatching(/no restorable native session/)
      });
      expect(h.runtime.resumeSquadMember).not.toHaveBeenCalled();
      expect(h.runtime.deliverSquadMember).not.toHaveBeenCalled();
    });

    it('reports a rejected resume prompt with a default reason when the runtime gives none', async () => {
      h.runtime.deliverSquadMember.mockResolvedValue({ bindingId: 'x', projectId: 'p1', generation: 2, assignmentId: 'a', idempotencyKey: 'k', state: 'rejected' } as never);
      const req = resumeReq();
      const result = await launchTeam('team1', 'p1', req as never);
      expect(result).toMatchObject({ ok: false, code: 'TEAM_LAUNCH_FAILED', message: expect.stringContaining('Modern squad resume prompt rejected: rejected') });
      expect(h.runtime.stopSquadMember).toHaveBeenCalled();
    });

    it('routes a thrown resume prompt delivery (transport/timeout) through failResume', async () => {
      h.runtime.deliverSquadMember.mockRejectedValue(new Error('delivery timeout'));
      const req = resumeReq();
      const result = await launchTeam('team1', 'p1', req as never);
      expect(result).toMatchObject({ ok: false, code: 'TEAM_LAUNCH_FAILED', message: expect.stringContaining('Modern squad resume prompt delivery failed: delivery timeout') });
      expect(h.runtime.stopSquadMember).toHaveBeenCalled();
      expect(lifecycle(req.launchRequestId).workers.some(worker => worker.bindingState === 'BOUND' && !worker.capacityReleased && worker.process === 'running')).toBe(false);
    });

    it('holds the worker UNCERTAIN, with capacity kept, and reports the failed slot when no stop is confirmed', async () => {
      h.runtime.deliverSquadMember.mockResolvedValue({ bindingId: 'x', projectId: 'p1', generation: 2, assignmentId: 'a', idempotencyKey: 'k', state: 'rejected', reason: 'stale' } as never);
      h.runtime.stopSquadMember.mockRejectedValueOnce(new Error('stop transport down')).mockResolvedValue(false);
      const req = resumeReq();
      const result = await launchTeam('team1', 'p1', req as never);
      expect(result).toMatchObject({ ok: false, code: 'TEAM_LAUNCH_FAILED', message: expect.stringContaining('stop unconfirmed') });
      const record = lifecycle(req.launchRequestId);
      const uncertain = record.workers.filter(worker => worker.bindingState === 'UNCERTAIN');
      expect(uncertain.length).toBeGreaterThan(0);
      expect(uncertain.every(worker => worker.capacityReleased === false && worker.generation === 2)).toBe(true);
      expect(record.workers.some(worker => worker.bindingState === 'TERMINAL')).toBe(false);
    });

    it('stops the resumed thread without delivering a prompt when the launch is canceled before the acknowledge', async () => {
      const req = resumeReq();
      let canceled = false;
      h.runtime.resumeSquadMember.mockImplementation(async request => {
        if (!canceled) {
          canceled = true;
          expect((await host.cancelTeamLaunch(req.callerPrincipalId, req.launchRequestId)).ok).toBe(true);
        }
        return { bindingId: request.bindingId, projectId: request.projectId, generation: request.newGeneration, providerThreadId: request.expectedProviderThreadId };
      });
      const result = await launchTeam('team1', 'p1', req as never);
      expect(result.ok && result.value.launched).not.toBe(4);
      expect(h.runtime.deliverSquadMember).not.toHaveBeenCalled();
      expect(h.runtime.stopSquadMember).toHaveBeenCalled();
      expect(lifecycle(req.launchRequestId).workers.some(worker => worker.bindingState === 'BOUND')).toBe(false);
    });

    it('cancels before the resume prompt and refuses later reservations once the launch is canceled after the acknowledge', async () => {
      const req = resumeReq();
      let canceledThread: string | undefined;
      h.afterModernAck = async (_recordId, slotId, acknowledged) => {
        if (canceledThread || !acknowledged) return;
        canceledThread = lifecycle(req.launchRequestId).workers.find(worker => worker.slotId === slotId)!.threadId;
        await host.cancelTeamLaunch(req.callerPrincipalId, req.launchRequestId);
      };
      const result = await launchTeam('team1', 'p1', req as never);
      expect(canceledThread).toBeDefined();
      expect(result).toMatchObject({ ok: false, message: expect.stringContaining('Modern squad launch canceled before the resume prompt') });
      expect(h.runtime.deliverSquadMember).not.toHaveBeenCalled();
      expect(h.runtime.createSquadMember).not.toHaveBeenCalled();
      expect(h.runtime.stopSquadMember).toHaveBeenCalledWith(canceledThread, 'p1', expect.any(Number));
      expect(['canceled', 'cancel-pending']).toContain(lifecycle(req.launchRequestId).state);
    });

    it('still resumes when refreshing the recovery snapshot fails', async () => {
      h.runtime.getSquadMemberStatus.mockRejectedValue(new Error('status unavailable'));
      const req = resumeReq();
      const result = await launchTeam('team1', 'p1', req as never);
      expect(result).toMatchObject({ ok: true, value: { launched: 4 } });
      expect(h.runtime.deliverSquadMember).toHaveBeenCalledTimes(4);
    });
  });

  describe('Modern preflight refusals and permission mapping', () => {
    it.each([
      ['a remote project', () => { h.projects[0].remote = { host: 'ssh-box' }; h.projects[0].hostId = 'other-host'; }, {}, /local project/i],
      ['a CLI-shaped native-recovery slot', () => {}, { nativeRecovery: true }, /no restorable native session/],
      ['persona tool overrides', () => { h.personas[1] = persona('w1', { allowedTools: ['Bash'] }); }, {}, /tool or sandbox overrides/],
      ['plan-only personas', () => { h.personas[1] = persona('w1', { permissionMode: 'plan' }); }, {}, /plan-only execution/]
    ] as const)('refuses %s before preflight or create', async (_label, arrange, slotExtra, message) => {
      arrange();
      const req = structuredReq();
      const slots = req.slots.map((slot, index) => index === 0 && 'nativeRecovery' in slotExtra
        ? { ...slot, nativeRecovery: { role: 'worker', slotId: slot.slotId, personaId: 'w1', profileId: 'claude', nativeConversationId: 'native-1' } }
        : slot);
      const result = await launchTeam('team1', 'p1', { ...req, slots } as never);
      // A pinned Modern Squad on a remote Project is refused by the transport resolver before preflight.
      expect(result).toMatchObject({ ok: false, code: _label === 'a remote project' ? 'TRANSPORT_UNAVAILABLE' : 'UNSUPPORTED', message: expect.stringMatching(message) });
      // The CLI-shaped recovery fence runs after preflight (it needs the resolved host); nothing is created.
      if (!/no restorable native session/.test(String(message))) expect(h.runtime.preflightSquadRuntime).not.toHaveBeenCalled();
      expect(h.runtime.createSquadMember).not.toHaveBeenCalled();
      expect(h.creates).toEqual([]);
    });

    it('stringifies a non-Error preflight failure into the UNSUPPORTED refusal', async () => {
      h.runtime.preflightSquadRuntime.mockRejectedValue('runtime offline');
      expect(await launchTeam('team1', 'p1', structuredReq())).toMatchObject({
        ok: false, code: 'UNSUPPORTED', message: 'runtime offline'
      });
      expect(h.runtime.createSquadMember).not.toHaveBeenCalled();
    });

    it('falls back to a generic refusal when an unavailable runtime gives no reason', async () => {
      h.runtime.preflightSquadRuntime.mockResolvedValue({ ...readyRuntime(), ready: false });
      expect(await launchTeam('team1', 'p1', structuredReq())).toMatchObject({
        ok: false, code: 'UNSUPPORTED', message: 'Modern squad runtime is unavailable'
      });
      expect(h.runtime.createSquadMember).not.toHaveBeenCalled();
    });

    it('maps persona permission modes onto the runtime and preflight selections', async () => {
      h.personas = [persona('orch'), persona('w1', { permissionMode: 'bypassPermissions' }), persona('w2', { permissionMode: 'acceptEdits' })];
      const result = await launchTeam('team1', 'p1', structuredReq());
      expect(result.ok).toBe(true);
      expect(h.runtime.createSquadMember.mock.calls.map(([request]) => request.permissionMode))
        .toEqual(['full', 'full', 'accept-edits', 'accept-edits']);
      expect(h.runtime.preflightSquadRuntime.mock.calls[0][0].selections.map(selection => selection.permissionMode))
        .toEqual(['full', 'full', 'accept-edits', 'accept-edits']);
    });

    it('launches default-permission Modern personas with accept-edits for ACP preflight and create', async () => {
      h.personas = [persona('orch', { permissionMode: 'default' }), persona('w1', { permissionMode: 'default' }), persona('w2', { permissionMode: 'default' })];
      const result = await launchTeam('team1', 'p1', structuredReq());
      expect(result).toMatchObject({ ok: true, value: { launched: 4, failedSlots: [] } });
      expect(h.runtime.preflightSquadRuntime.mock.calls[0][0].selections.map(selection => selection.permissionMode))
        .toEqual(['accept-edits', 'accept-edits', 'accept-edits', 'accept-edits']);
      expect(h.runtime.createSquadMember.mock.calls.map(([request]) => request.permissionMode))
        .toEqual(['accept-edits', 'accept-edits', 'accept-edits', 'accept-edits']);
    });

    it('falls back to accept-edits for autonomous OpenCode slots before preflight and create', async () => {
      h.config.teamLaunchEnabled = true;
      h.personas[2] = persona('w2', { baseProfile: 'opencode' });
      const result = await launchTeam('team1', 'p1', { ...structuredReq(), coordinationMode: 'freeform' } as never);
      expect(result.ok).toBe(true);
      expect(h.runtime.preflightSquadRuntime.mock.calls[0][0].selections.map(selection => selection.permissionMode))
        .toEqual(['auto', 'auto', 'accept-edits', 'auto']);
      expect(h.runtime.createSquadMember.mock.calls.map(([request]) => request.permissionMode))
        .toEqual(['auto', 'auto', 'accept-edits', 'auto']);
    });
  });

  describe('Modern per-slot launch guards', () => {
    it('stops creating members once the authorized persona context changes', async () => {
      h.runtime.createSquadMember.mockImplementationOnce(async request => {
        h.personas = [persona('orch'), persona('w1', { appendSystemPrompt: 'mutated' }), persona('w2')];
        h.modernMembers.set(request.bindingId, request);
        return { threadId: request.bindingId };
      });
      const result = await launchTeam('team1', 'p1', structuredReq());
      expect(h.runtime.createSquadMember).toHaveBeenCalledTimes(1);
      expect(result.ok ? result.value.failedSlots.length : 1).toBeGreaterThan(0);
      expect(h.creates).toEqual([]);
    });

    it('stops a slot whose reservation cannot create without calling the runtime', async () => {
      h.reserveOverride = (reservation) => ({ ...reservation, mayCreate: false });
      const result = await launchTeam('team1', 'p1', structuredReq());
      expect(h.runtime.createSquadMember).not.toHaveBeenCalled();
      expect(result.ok ? result.value.launched : 0).toBe(0);
      expect(h.creates).toEqual([]);
    });

    it('marks a slot uncertain when create fails with a non-Error value', async () => {
      const req = structuredReq();
      h.runtime.createSquadMember.mockRejectedValue('create receipt lost');
      h.runtime.getSquadMemberStatus.mockRejectedValue('runtime status unavailable');
      h.runtime.isSquadMemberLive.mockResolvedValue(false);
      h.runtime.stopSquadMember.mockResolvedValue(false);
      expect((await launchTeam('team1', 'p1', req)).ok).toBe(false);
      const lost = h.runtime.createSquadMember.mock.calls[0][0];
      expect(lifecycle(req.launchRequestId).workers.find(worker => worker.threadId === lost.bindingId))
        .toMatchObject({ bindingState: 'UNCERTAIN', capacityReleased: false });
    });

    it('refuses to create once the launch deadline elapses during preflight', async () => {
      h.runtime.preflightSquadRuntime.mockImplementation(async () => {
        await new Promise(resolve => setTimeout(resolve, 15));
        return readyRuntime();
      });
      const result = await launchTeam('team1', 'p1', { ...structuredReq(), policy: { deadlineMs: 1 } } as never);
      expect(result.ok).toBe(false);
      expect(h.runtime.createSquadMember).not.toHaveBeenCalled();
      expect(h.creates).toEqual([]);
    });

    it('passes slot-label and team titles through, falling back to the persona name', async () => {
      const result = await launchTeam('team1', 'p1', structuredReq());
      expect(result.ok).toBe(true);
      expect(h.runtime.createSquadMember.mock.calls.map(([request]) => request.title)).toEqual(['W1', 'W1', 'Second', 'Team One']);
    });
  });

  describe('Modern slot models on the installed Grok Build engine (#1180)', () => {
    const grok = (extra: Record<string, unknown>, listed: string[] = ['grok-4', 'grok-3']) => {
      const cursor = providerFor('cursor' as never) as any;
      h.installedVersions[cursor.adapter.descriptor.id] = 'grok-engine:1.2.3';
      const listing = vi.spyOn(cursor, 'discoverEngineModelTargets').mockResolvedValue(listed);
      h.personas[1] = persona('w1', { baseProfile: 'cursor', ...extra });
      return listing;
    };
    afterEach(() => vi.restoreAllMocks());

    it('launches a slot whose explicit model the engine lists', async () => {
      const listing = grok({ harnessRouting: { schemaVersion: 1, byAdapter: { cursor: { modelTargetId: 'grok-4' } } } });
      const result = await launchTeam('team1', 'p1', structuredReq());
      expect(result.ok).toBe(true);
      expect(listing).toHaveBeenCalled();
      expect(h.runtime.createSquadMember.mock.calls.map(([request]) => request.model)).toContain('grok-4');
    });

    it('refuses a slot whose explicit model the engine does not list, before preflight or create', async () => {
      grok({ harnessRouting: { schemaVersion: 1, byAdapter: { cursor: { modelTargetId: 'composer-9' } } } }, ['grok-3']);
      const result = await launchTeam('team1', 'p1', structuredReq());
      expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/does not offer model composer-9.*grok-3/) });
      expect(h.runtime.preflightSquadRuntime).not.toHaveBeenCalled();
      expect(h.runtime.createSquadMember).not.toHaveBeenCalled();
    });

    it('does not consult the engine listing for a portable level', async () => {
      const listing = grok({ modelLevel: 'high' });
      const result = await launchTeam('team1', 'p1', structuredReq());
      expect(result.ok).toBe(true);
      expect(listing).not.toHaveBeenCalled();
    });
  });

  describe('Modern execution wiring callbacks', () => {
    const claimExecution = async (launchRequestId: string) => (await h.squadOpts.store.claim({
      callerPrincipalId: `exec-owner-${seq}`, projectId: 'p1', teamId: 'team1', jobTitle: 'Work', requestDigest: `digest-${launchRequestId}`,
      launchRequestId, resolvedModels: [], request: { version: 1, slots: [{ initialTask: 'Work' }], resolvedModels: [] }
    })).record as { id: string };
    const launchBound = async () => {
      const execution = await claimExecution(`exec-${reqId()}`);
      const req = { ...structuredReq(), executionId: execution.id };
      const result = await launchTeam('team1', 'p1', req as never);
      expect(result.ok, result.ok ? undefined : result.message).toBe(true);
      const member = h.runtime.createSquadMember.mock.calls[0][0];
      expect(member.executionId).toBe(execution.id);
      return { execution, req, member };
    };
    const correlation = (executionId: string) => ({ executionId, assignmentId: 'assignment-1', idempotencyKey: 'key-1' });

    it.each([
      ['supervised', ['accept-edits', 'accept-edits', 'accept-edits', 'accept-edits']],
      ['autonomous', ['auto', 'auto', 'auto', 'full']],
      ['full-yolo', ['full', 'full', 'full', 'full']]
    ] as const)('applies the saved %s policy to both Thread preflight and creation', async (autonomy, expected) => {
      Object.assign(h.teams[0], { autonomy, source: 'user' });
      await launchBound();
      expect(h.runtime.createSquadMember.mock.calls.map(([request]) => request.permissionMode)).toEqual(expected);
      expect(h.runtime.preflightSquadRuntime.mock.calls[0][0].selections.map(slot => slot.permissionMode)).toEqual(expected);
    });

    it('does not trust a project-defined YOLO request', async () => {
      Object.assign(h.teams[0], { autonomy: 'full-yolo', source: { projectId: 'p1' } });
      await launchBound();
      expect(h.runtime.createSquadMember.mock.calls.map(([request]) => request.permissionMode))
        .toEqual(['auto', 'auto', 'auto', 'accept-edits']);
    });

    it('uses provider Auto for default durable workers, respecting persona limits and the coordinator', async () => {
      h.personas[2] = persona('w2', { permissionMode: 'acceptEdits' });
      await launchBound();
      const modes = ['auto', 'auto', 'accept-edits', 'accept-edits'];
      expect(h.runtime.createSquadMember.mock.calls.map(([request]) => request.permissionMode)).toEqual(modes);
      expect(h.runtime.preflightSquadRuntime.mock.calls[0][0].selections.map(slot => slot.permissionMode)).toEqual(modes);
    });

    it('uses the server catalogue when Electron main has no provider registrations', async () => {
      threadProviderHandles.forEach(handle => handle.unregister());
      threadProviderHandles = [];
      Object.assign(h.teams[0], { autonomy: 'autonomous', source: 'user' });
      h.runtime.preflightSquadRuntime.mockResolvedValue({
        ...readyRuntime(), modelReasoningLevels: [null, null, null, ['medium']],
        providers: [{ providerId: 'claude-code', available: true,
          permissionModes: ['accept-edits', 'auto', 'full'], reasoningLevels: ['medium', 'high'] }]
      });
      await launchBound();
      const requests = h.runtime.preflightSquadRuntime.mock.calls.map(([request]) => request);
      expect(requests[0]).toMatchObject({ providerIds: ['claude-code'], selections: [] });
      expect(requests[1].hostId).toBe(HOST_ID);
      expect(requests[1].selections.map(slot => slot.permissionMode)).toEqual(['auto', 'auto', 'auto', 'full']);
      const members = h.runtime.createSquadMember.mock.calls.map(([member]) => member);
      expect(members.map(member => member.permissionMode)).toEqual(['auto', 'auto', 'auto', 'full']);
      expect(members.at(-1)?.reasoningLevel).toBe('medium');
    });

    it('uses the Thread automatic reviewer even if the CLI has no Auto classifier', async () => {
      threadProviderHandles.push(registerThreadProvider('test', { id: 'codex', displayName: 'Codex',
        capabilities: { supportsServiceTier: false, fork: 'none', supportsThreadArchive: false,
          supportsThreadRename: false, permissionModes: ['accept-edits', 'auto', 'full'], reasoningLevels: ['medium'] }, composerActions: [] }));
      h.runtime.preflightSquadRuntime.mockResolvedValue({
        ...readyRuntime(), providers: [...readyRuntime().providers, { providerId: 'codex', available: true }]
      });
      h.personas[1] = persona('w1', { baseProfile: 'codex' });
      h.personas[2] = persona('w2', { baseProfile: 'codex', executionState: 'accept-edits' });
      await launchBound();
      expect(h.runtime.createSquadMember.mock.calls.map(([request]) => request.permissionMode))
        .toEqual(['auto', 'auto', 'accept-edits', 'accept-edits']);
    });

    it.each([{ autoModeEnabled: false }, { defaultThreadPermissionMode: 'accept-edits' }])(
      'preserves restricted defaults for durable workers (%j)', async settings => {
        Object.assign(h.config, settings);
        const { member } = await launchBound();
        expect(member.permissionMode).toBe('accept-edits');
      });

    it('steers replies and coordinator messages, while assignments wait for idle', async () => {
      const { member } = await launchBound();
      expect(await h.drainOpts.reply(member.bindingId, 'pull', { assignmentId: 'a', idempotencyKey: 'k' })).toBe(true);
      expect(h.runtime.deliverSquadMember).toHaveBeenLastCalledWith(expect.objectContaining({ coordinationMessage: true }));
      expect(await h.squadOpts.replyToSession(member.bindingId, 'correction')).toBe(true);
      expect(h.runtime.deliverSquadMember).toHaveBeenLastCalledWith(expect.objectContaining({ coordinationMessage: true }));
      expect(await h.squadOpts.deliverToWorker(member.bindingId, 'ordinary')).toBe(true);
      expect(h.runtime.deliverSquadMember.mock.calls.at(-1)![0]).not.toHaveProperty('coordinationMessage');
    });

    it('delivers assignments only to the exact Modern member bound to that execution', async () => {
      const { execution, member } = await launchBound();
      const other = await claimExecution(`exec-other-${reqId()}`);

      expect(await h.squadOpts.deliverAssignment(member.bindingId, 'do it', correlation(execution.id))).toMatchObject({ state: 'accepted' });
      expect(h.runtime.deliverSquadMember).toHaveBeenLastCalledWith({ bindingId: member.bindingId, generation: member.generation,
        projectId: 'p1', assignmentId: 'assignment-1', idempotencyKey: 'key-1', message: 'do it' });
      h.runtime.deliverSquadMember.mockClear();

      // Unknown execution, cross-execution member, and an unbound non-PTY session all fail closed.
      expect(await h.squadOpts.deliverAssignment(member.bindingId, 'x', correlation('missing-execution'))).toEqual({ state: 'rejected' });
      expect(await h.squadOpts.deliverAssignment(member.bindingId, 'x', correlation(other.id))).toEqual({ state: 'rejected' });
      expect(await h.squadOpts.deliverAssignment('not-a-member', 'x', correlation(execution.id))).toEqual({ state: 'rejected' });
      expect(h.runtime.deliverSquadMember).not.toHaveBeenCalled();
    });

    it('settles completion receipts only for the bound member and rejects a refused receipt', async () => {
      const { execution, member } = await launchBound();
      const settled = { ...correlation(execution.id), workerSessionId: member.bindingId };
      const receipt = await h.squadOpts.onWorkSettled(settled);
      h.runtime.getSquadMemberStatus.mockImplementationOnce(async request => ({ ...statusFor(request), status: 'active' }));
      await expect(receipt.isTurnActive()).resolves.toBe(true);
      await expect(receipt.isTurnActive()).resolves.toBe(false);
      expect(h.runtime.getSquadMemberStatus).toHaveBeenLastCalledWith({
        bindingId: member.bindingId, generation: member.generation, projectId: 'p1'
      });
      expect(h.runtime.completeSquadMemberDelivery).toHaveBeenCalledWith({ bindingId: member.bindingId, generation: member.generation,
        projectId: 'p1', assignmentId: 'assignment-1', idempotencyKey: 'key-1' });

      h.runtime.completeSquadMemberDelivery.mockClear();
      await h.squadOpts.onWorkSettled({ ...settled, executionId: 'missing-execution' });
      await h.squadOpts.onWorkSettled({ ...settled, workerSessionId: 'not-a-member' });
      expect(h.runtime.completeSquadMemberDelivery).not.toHaveBeenCalled();

      h.runtime.completeSquadMemberDelivery.mockImplementation(async request => ({ ...request, state: 'uncertain' }));
      await expect(h.squadOpts.onWorkSettled(settled)).rejects.toThrow('Modern assignment completion receipt rejected');
    });

    it('replies to a bound Modern member through the runtime, honouring correlation and rejection', async () => {
      const { member } = await launchBound();
      expect(await h.squadOpts.replyToSession(member.bindingId, 'hello')).toBe(true);
      const uncorrelated = h.runtime.deliverSquadMember.mock.calls.at(-1)![0];
      expect(uncorrelated.idempotencyKey).toBe(uncorrelated.assignmentId);
      expect(await h.squadOpts.replyToSession(member.bindingId, 'again', { assignmentId: 'a-2', idempotencyKey: 'k-2' })).toBe(true);
      expect(h.runtime.deliverSquadMember.mock.calls.at(-1)![0]).toMatchObject({ assignmentId: 'a-2', idempotencyKey: 'k-2' });
      expect(h.runtime.deliverSquadMember.mock.calls.at(-1)![0]).not.toHaveProperty('squadNotice');
      const squadNotice = { kind: 'delivery-failed', count: 1 };
      expect(await h.squadOpts.replyToSession(member.bindingId, 'original', squadNotice)).toBe(true);
      expect(h.runtime.deliverSquadMember.mock.calls.at(-1)![0]).toMatchObject({ message: 'original', squadNotice });
      expect(await h.squadOpts.deliverToWorker(member.bindingId, 'via worker')).toBe(true);

      h.runtime.deliverSquadMember.mockImplementation(async request => ({ ...request, state: 'rejected' } as never));
      expect(await h.squadOpts.replyToSession(member.bindingId, 'refused')).toBe(false);
      h.runtime.deliverSquadMember.mockClear();
      expect(await h.squadOpts.replyToSession('not-a-member', 'nobody')).toBe(false);
      expect(h.runtime.deliverSquadMember).not.toHaveBeenCalled();
      expect(h.drainOpts.isReplyIdempotent(member.bindingId)).toBe(true);
    });

    it('routes assignments, replies and drain checks for a CLI session through the PTY path', async () => {
      const execution = await claimExecution(`exec-pty-${reqId()}`);
      h.sessions.set('pty-1', { id: 'pty-1', status: 'running', projectId: 'p1', cohort: { executionId: execution.id, slotId: 'w1', role: 'worker' } });
      // A CLI session has no Modern binding, so the legacy injector answers (not the runtime).
      expect(['accepted', 'rejected']).toContain((await h.squadOpts.deliverAssignment('pty-1', 'cli work', correlation(execution.id))).state);
      expect(typeof await h.squadOpts.deliverToWorker('pty-1', 'cli worker')).toBe('boolean');
      await h.squadOpts.replyToSession('pty-1', 'cli reply');
      expect(h.runtime.deliverSquadMember).not.toHaveBeenCalled();
      // The session carries its own cohort, so no lifecycle lookup is needed and nothing is pending.
      expect(await h.drainOpts.pending('pty-1')).toEqual([]);
      expect(h.drainOpts.isReplyIdempotent('pty-1')).toBe(false);
      expect(h.drainOpts.isRestful('pty-1')).toBe(false);
    });

    it('treats an idle live Modern member as restful and a working one as not', async () => {
      const { req, member } = await launchBound();
      h.runtime.getSquadMemberStatus.mockImplementation(async request => ({ ...statusFor(request), status: 'idle', live: true }));
      await host.cancelTeamLaunch(req.callerPrincipalId, req.launchRequestId);
      expect(h.squadOpts.getAgentState(member.bindingId)).toBe('idle');
      expect(h.squadOpts.getWorkerLiveness(member.bindingId)).toBe('alive');
      expect(h.drainOpts.isRestful(member.bindingId)).toBe(true);
    });

    it('holds notifications during provider approval and allows steering as soon as it clears', async () => {
      const { req, member } = await launchBound();
      let pending = true;
      h.runtime.getSquadMemberStatus.mockImplementation(async request => ({
        ...statusFor(request), status: 'active', hasPendingInteraction: pending
      }));
      await host.reconcileModernMembers([lifecycle(req.launchRequestId)]);
      expect(h.drainOpts.canSteer(member.bindingId)).toBe(false);
      pending = false;
      await host.reconcileModernMembers([lifecycle(req.launchRequestId)]);
      expect(h.drainOpts.canSteer(member.bindingId)).toBe(true);
    });

    it('offers a pending command once to the same-run coordinator and fences the decision to the current claim', async () => {
      const { req, execution, member } = await launchBound();
      const record = lifecycle(req.launchRequestId);
      const worker = record.workers.find(row => row.threadId === member.bindingId)!;
      const coordinator = record.launchResult.orchestratorSessionId!;
      const review = { createdAt: Date.now(), command: 'node --test', cwd: null, reviewId: 'b'.repeat(64) };
      const job = { ...execution, state: 'RUNNING', callerPrincipalId: record.callerPrincipalId,
        teamLaunchRequestId: record.launchRequestId, projectId: worker.projectId,
        workUnits: [{ id: 'unit', state: 'CLAIMED', assignedSlotId: worker.slotId, claimId: 'current' }] };
      const read = vi.spyOn(h.squadOpts.store, 'getInProject').mockResolvedValue(job);
      try {
        h.runtime.deliverSquadMember.mockClear();
        h.runtime.decideSquadCommand.mockClear();
        h.runtime.getSquadMemberStatus.mockImplementation(async request => request.bindingId === member.bindingId
          ? { ...statusFor(request), status: 'active', hasPendingInteraction: true, commandReview: review }
          : { ...statusFor(request), status: 'active' });
        await host.reconcileModernMembers([record]);
        await host.reconcileModernMembers([record]);
        expect(h.runtime.deliverSquadMember).toHaveBeenCalledOnce();
        expect(h.runtime.deliverSquadMember).toHaveBeenCalledWith(expect.objectContaining({
          bindingId: coordinator, coordinationMessage: true, message: expect.stringContaining('node --test')
        }));
        expect(h.squadOpts.canSteerCoordinator(coordinator)).toBe(true);
        expect(h.squadOpts.canSteerCoordinator(member.bindingId)).toBe(false);
        const offer = h.runtime.deliverSquadMember.mock.calls[0][0];
        expect(offer.message).toContain(offer.assignmentId);
        const decide = (id: string, key = offer.assignmentId) => h.squadOpts.decideWorkerCommand(job, id, worker.slotId, key, 'deny');
        expect(await decide('wrong')).toBe(false);
        expect(await decide(coordinator, 'stale')).toBe(false);
        expect(await decide(coordinator)).toBe(true);
        job.workUnits[0].claimId = 'new';
        expect(await decide(coordinator)).toBe(false);
        job.workUnits[0].claimId = 'current';
        review.createdAt -= 61_000;
        expect(await decide(coordinator)).toBe(false);
        expect(h.runtime.decideSquadCommand).toHaveBeenCalledOnce();
        expect(h.runtime.decideSquadCommand).toHaveBeenCalledWith(expect.objectContaining({
          generation: worker.generation, bindingId: worker.threadId, reviewId: review.reviewId, decision: 'deny'
        }));
      } finally { read.mockRestore(); }
    });

    it('withholds offers for a different claimant, late claims and stale approval requests', async () => {
      const { req, execution, member } = await launchBound();
      const record = lifecycle(req.launchRequestId);
      const now = Date.now();
      const review = { createdAt: now, command: 'node --test', cwd: null, reviewId: 'c'.repeat(64) };
      const worker = record.workers.find(row => row.threadId === member.bindingId)!;
      const unit = { id: 'work', state: 'CLAIMED', claimId: 'current', assignedSlotId: worker.slotId,
        claimedBy: { sessionId: 'other' }, claimedAt: now };
      const job = { ...execution, state: 'RUNNING', callerPrincipalId: record.callerPrincipalId,
        teamLaunchRequestId: record.launchRequestId, projectId: 'p1', workUnits: [unit] };
      const read = vi.spyOn(h.squadOpts.store, 'getInProject').mockResolvedValue(job);
      try {
        h.runtime.deliverSquadMember.mockClear();
        h.runtime.getSquadMemberStatus.mockImplementation(async request => ({
          ...statusFor(request), status: 'active', hasPendingInteraction: request.bindingId === member.bindingId,
          ...(request.bindingId === member.bindingId ? { commandReview: review } : {})
        }));
        await host.reconcileModernMembers([record]);
        unit.claimedBy.sessionId = member.bindingId;
        unit.claimedAt = now + 1;
        await host.reconcileModernMembers([record]);
        unit.claimedAt = review.createdAt = now - 65_000;
        await host.reconcileModernMembers([record]);
        expect(h.runtime.deliverSquadMember).not.toHaveBeenCalled();
        unit.claimedAt = review.createdAt = now;
        await host.reconcileModernMembers([record]);
        expect(h.runtime.deliverSquadMember).toHaveBeenCalledOnce();
      } finally { read.mockRestore(); }
    });

    it('drains pending deliveries only for an active bound Modern member', async () => {
      const { member } = await launchBound();
      expect(await h.drainOpts.pending(member.bindingId)).toEqual([]);
      expect(await h.drainOpts.pending('not-a-member')).toEqual([]);
    });

    it('projects runtime status into agent state, liveness and drain restfulness', async () => {
      const { req, member } = await launchBound();
      h.runtime.getSquadMemberStatus.mockImplementation(async request => ({ ...statusFor(request), status: 'active', live: true, eventSequence: 1 }));
      h.runtime.stopSquadMember.mockResolvedValue(false);
      await host.cancelTeamLaunch(req.callerPrincipalId, req.launchRequestId);
      expect(h.squadOpts.getAgentState(member.bindingId)).toBe('working');
      expect(h.squadOpts.getWorkerLiveness(member.bindingId)).toBe('alive');
      expect(h.drainOpts.isRestful(member.bindingId)).toBe(false);

      h.runtime.getSquadMemberStatus.mockImplementation(async request => ({ ...statusFor(request), status: 'idle', live: false }));
      await host.cancelTeamLaunch(req.callerPrincipalId, req.launchRequestId);
      expect(h.squadOpts.getAgentState(member.bindingId)).toBe('idle');
      expect(h.squadOpts.getWorkerLiveness(member.bindingId)).toBe('unknown');
      expect(h.drainOpts.isRestful(member.bindingId)).toBe(false);
      // Capacity stays held: neither observation is exact terminal evidence.
      expect(lifecycle(req.launchRequestId).workers.find(worker => worker.threadId === member.bindingId)).toMatchObject({ capacityReleased: false });
    });

    it('planless durable Modern coordinator registers once via MCP and gets no plan-file handoff (B1)', async () => {
      const execution = await claimExecution(`exec-${reqId()}`);
      const req = { ...structuredReq(), executionId: execution.id, jobContext: { objective: 'List root files' } };
      const result = await launchTeam('team1', 'p1', req as never);
      expect(result.ok).toBe(true);
      const orchestrator = h.runtime.createSquadMember.mock.calls.map(([request]) => request).find((request) => request.role === 'orchestrator')!;
      expect(orchestrator.prompt).toContain('`execution.plan.register` EXACTLY ONCE');
      expect(orchestrator.prompt).not.toContain('.zana/execution-plan-');
      expect(orchestrator.prompt).not.toContain('file-write tool');
      expect(h.creates).toEqual([]);
    });
  });
});

describe('launchTeam CLI durable coordinator permissions and recovery', () => {
  const claimExecution = async () => (await h.squadOpts.store.claim({
    callerPrincipalId: `cli-owner-${seq}`, projectId: 'p1', teamId: 'team1', jobTitle: 'Work', requestDigest: `digest-${reqId()}`,
    launchRequestId: `exec-${reqId()}`, resolvedModels: [], request: { version: 1, slots: [{ initialTask: 'Work' }], resolvedModels: [] }
  })).record as { id: string };
  const launchPlanless = async () => {
    const execution = await claimExecution();
    const result = await launchTeam('team1', 'p1', {
      callerPrincipalId: 'owner', launchRequestId: reqId(), coordinationMode: 'freeform', executionId: execution.id,
      jobContext: { objective: 'List root files' },
      slots: SLOT_IDS.map((slotId) => ({ slotId, initialTask: `task ${slotId}` }))
    } as never);
    expect(result.ok).toBe(true);
    return { execution, orchestrator: h.creates.find((create) => create.cohort?.role === 'orchestrator') };
  };

  it('routes CLI command reviews and subsequent wakes only to a bound recovery monitor', async () => {
    const execution = await claimExecution();
    const launchRequestId = reqId();
    const req = { callerPrincipalId: 'owner', launchRequestId, coordinationMode: 'structured' as const,
      executionId: execution.id, slots: SLOT_IDS.map(slotId => ({ slotId, initialTask: 'work' })) };
    expect(await launchTeam('team1', 'p1', req as never)).toMatchObject({ ok: true });
    const readLaunch = () => h.squadOpts.getTeamLaunch('owner', launchRequestId);
    const record: TeamLifecycleRecord = await readLaunch();
    const leader = record.launchResult.orchestratorSessionId!;
    const worker = [...h.sessions.values()].find(session => session.cohort.role === 'worker');
    const slotId = worker.cohort.slotId;
    Object.assign(worker, { profile: 'codex', personaId: 'w1', cwd: projectDir });
    const job = { ...execution, projectId: 'p1', teamId: 'team1', state: 'RUNNING', callerPrincipalId: 'owner',
      teamLaunchRequestId: launchRequestId, effectiveOwnerPrincipalIds: [] as string[],
      workUnits: [{ id: 'work', state: 'CLAIMED', claimId: 'current', assignedSlotId: slotId }] };
    const read = vi.spyOn(h.squadOpts.store, 'getInProject').mockResolvedValue(job);
    try {
      const resolve = () => h.reviewOpts.resolve('p1', worker.id);
      expect(await h.reviewOpts.resolve('other', worker.id)).toBeUndefined();
      expect(await h.reviewOpts.resolve('p1', leader)).toBeUndefined();
      expect(await h.reviewOpts.resolve('p1', 'missing')).toBeUndefined();
      expect(h.reviewOpts.idle(worker.id)).toBe(false);
      expect(await resolve()).toMatchObject({ coordinatorId: leader, workerId: worker.id, slotId, claimId: 'current' });
      worker.extraArgs = ['--sandbox', 'read-only'];
      expect(await resolve()).toBeUndefined();
      worker.extraArgs = [];
      expect(await h.squadOpts.decideWorkerCommand(job, leader, slotId, 'expired', 'allow_once')).toBe(false);
      await h.exitSeat(leader);
      h.sessions.delete(leader);
      const monitor = { id: 'replacement', status: 'running', projectId: 'p1', cohort: { executionId: execution.id,
        role: 'orchestrator', slotId: 'orchestrator:recovery', teamId: 'team1' } };
      h.sessions.set(monitor.id, monitor);
      expect(await resolve()).toBeUndefined();
      expect((await readLaunch()).launchResult.orchestratorSessionId).toBe(leader);
      job.effectiveOwnerPrincipalIds = [monitor.id];
      expect(await resolve()).toMatchObject({ coordinatorId: monitor.id, workerId: worker.id, slotId });
      const routed = await readLaunch();
      expect(routed.launchResult.orchestratorSessionId).toBe(monitor.id);
      expect(routed.workers).toContainEqual(expect.objectContaining({ sessionId: monitor.id, process: 'running' }));
      expect(routed.workers).toContainEqual(expect.objectContaining({ sessionId: worker.id, slotId }));
      expect(await h.squadOpts.getTeamLaunch('wrong-owner', launchRequestId)).toBeUndefined();
    } finally { read.mockRestore(); }
  });

  it('grants the orchestrator exactly its own plan file and keeps the file handoff prompt', async () => {
    const { execution, orchestrator } = await launchPlanless();
    const rel = `.zana/execution-plan-${execution.id}.md`;
    expect(orchestrator.authoredPlanPaths).toEqual([
      join(projectDir, rel),
      join(projectDir, `.zana/execution-plan-corrected-${execution.id}.md`),
      join(projectDir, `.zana/execution-plan-correction-${execution.id}.md`)
    ]);
    // The prompt names the same absolute file the grant covers and the host reads.
    expect(JSON.stringify([orchestrator.openingPrompt, orchestrator.extraArgs])).toContain(`Write your COMPLETE portable-executable plan to \`${join(projectDir, rel)}\``);
    expect(orchestrator.autonomous).toBe(false);
    for (const worker of h.creates.filter((create) => create.cohort?.role === 'worker')) {
      expect(worker.authoredPlanPaths).toBeUndefined();
    }
  });

  it('gives no grant when the orchestrator persona cannot write files', async () => {
    h.personas = [persona('orch', { deniedTools: ['Edit'] }), persona('w1'), persona('w2')];
    const { orchestrator } = await launchPlanless();
    expect(orchestrator.authoredPlanPaths).toBeUndefined();
  });

  it('gives no grant to a remote project PTY', async () => {
    h.projects = [{ id: 'p1', name: 'Remote', path: projectDir, hostId: 'other-host', remote: { host: 'ssh-box' } }];
    const { orchestrator } = await launchPlanless();
    expect(orchestrator.authoredPlanPaths).toBeUndefined();
  });
});

describe('launchTeam Squad seat preflight and marker (#675)', () => {
  const lifecycleRecords = (): TeamLifecycleRecord[] => {
    try {
      return (JSON.parse(readFileSync(join(h.root, 'team-lifecycle.json'), 'utf8')) as { records: TeamLifecycleRecord[] }).records;
    } catch {
      return [];
    }
  };
  const seatReq = (coordinationMode?: string) => ({
    callerPrincipalId: 'owner', launchRequestId: reqId(), ...(coordinationMode ? { coordinationMode } : {}),
    slots: SLOT_IDS.map((slotId) => ({ slotId, initialTask: `t ${slotId}` }))
  });
  const durable = { coordinationMode: 'structured' };

  it.each(['cursor', 'pi'])('refuses a durable launch with a %s seat before any PTY or claim (REQ-5, REQ-16)', async (harness) => {
    h.personas = [persona('orch'), persona('w1', { baseProfile: harness }), persona('w2')];
    const before = lifecycleRecords().length;
    const req = seatReq(durable.coordinationMode);
    const result = await launchTeam('team1', 'p1', req as never);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('W1');
    expect(result.message.toLowerCase()).toContain(harness);
    // Cursor can carry a seat but only on cursor-yolo (#804); Pi still cannot reach the execution tools (#994).
    expect(result.message).toMatch(harness === 'cursor' ? /prompts for every tool call.*cursor-yolo/i : /execution tools/i);
    expect(h.creates).toHaveLength(0);
    expect(lifecycleRecords()).toHaveLength(before);
    expect(lifecycleRecords().some((r) => r.launchRequestId === req.launchRequestId)).toBe(false);
  });

  it.each(['cursor'])('also refuses a non-durable launch with a %s seat, since a restricted profile cannot run unattended (CodeNod OBL-005)', async (harness) => {
    h.personas = [persona('orch'), persona('w1', { baseProfile: harness }), persona('w2')];
    const result = await launchTeam('team1', 'p1', seatReq() as never);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/prompts for every tool call/i);
    expect(h.creates).toHaveLength(0);
  });

  it('refuses a non-durable pi seat whose persona has only advisory denies, since nothing could deliver them (CodeNod OBL-006)', async () => {
    h.personas = [persona('orch'), persona('w1', { baseProfile: 'pi', deniedTools: ['Bash(/usr/bin/gh:*)'] }), persona('w2')];
    const result = await launchTeam('team1', 'p1', seatReq() as never);
    expect(result.ok).toBe(false);
    expect(h.creates).toHaveLength(0);
  });

  it('names every refused seat in one message (REQ-6)', async () => {
    h.personas = [persona('orch', { baseProfile: 'grok' }), persona('w1', { baseProfile: 'cursor' }), persona('w2')];
    const result = await launchTeam('team1', 'p1', seatReq('structured') as never);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('ORCH');
    expect(result.message).toContain('W1');
    expect(result.message).not.toContain('W2');
    expect(h.creates).toHaveLength(0);
  });

  // Decision B (owner, 5 Nov): a Codex seat's shimmable denies are listed as advisory lines in its instructions and the seat launches.
  it('launches a Codex seat with shimmable denies, which ride its persona as advisory lines (REQ-6, decision B)', async () => {
    h.personas = [persona('orch'), persona('w1', { baseProfile: 'codex', deniedTools: ['Bash(gh:*)'] }), persona('w2')];
    const result = await launchTeam('team1', 'p1', seatReq('structured') as never);
    expect(result.ok).toBe(true);
    expect(h.creates.length).toBeGreaterThan(0);
    expect(h.creates.every((create) => create.squadSeat === true)).toBe(true);
  });

  it('launches a Codex persona holding Bash(gh:*), which the gate now enforces (F1, #804)', async () => {
    h.personas = [persona('orch'), persona('w1', { baseProfile: 'codex', appendSystemPrompt: 'Review only.', deniedTools: ['Bash(gh:*)'] }), persona('w2')];
    const result = await launchTeam('team1', 'p1', seatReq('job-team') as never);
    expect(result.ok).toBe(true);
    expect(h.creates).toHaveLength(4);
  });

  it('refuses a Codex persona whose deny the gate cannot express, naming the entry (OD9, #804)', async () => {
    h.personas = [persona('orch'), persona('w1', { baseProfile: 'codex', deniedTools: ['Edit(/etc/*)'] }), persona('w2')];
    const result = await launchTeam('team1', 'p1', seatReq('job-team') as never);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).toContain('Edit(/etc/*)');
    expect(h.creates).toHaveLength(0);
  });

  it('refuses a Codex seat with persona instructions on a remote project (REQ-6)', async () => {
    h.projects = [{ id: 'p1', name: 'Remote', path: projectDir, remote: { host: 'ssh-box' } }];
    h.personas = [persona('orch'), persona('w1', { baseProfile: 'codex', appendSystemPrompt: 'role' }), persona('w2')];
    const result = await launchTeam('team1', 'p1', seatReq('structured') as never);
    expect(result.ok).toBe(false);
    expect(h.creates).toHaveLength(0);
  });

  it('refuses an OpenCode seat with shimmable denies on a remote project (REQ-6)', async () => {
    h.projects = [{ id: 'p1', name: 'Remote', path: projectDir, remote: { host: 'ssh-box' } }];
    h.personas = [persona('orch'), persona('w1', { baseProfile: 'opencode', deniedTools: ['Bash(gh:*)'] }), persona('w2')];
    const result = await launchTeam('team1', 'p1', seatReq('structured') as never);
    expect(result.ok).toBe(false);
    expect(h.creates).toHaveLength(0);
  });

  it('launches an OpenCode seat with shimmable denies on Windows, since they are advisory (REQ-6, decision B)', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      h.personas = [persona('orch'), persona('w1', { baseProfile: 'opencode', deniedTools: ['Bash(gh:*)'] }), persona('w2')];
      const result = await launchTeam('team1', 'p1', seatReq('structured') as never);
      // OpenCode's denylist is 'none' (decision B): the deny is advisory, so Windows no longer refuses it.
      expect(result.ok).toBe(true);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });

  it('keeps a non-durable launch on a shell orchestrator working beside a refusal (REQ-16)', async () => {
    h.personas = [persona('orch', { baseProfile: 'shell' }), persona('w1'), persona('w2')];
    const partial = await launchTeam('team1', 'p1', seatReq() as never);
    expect(partial.ok).toBe(true);
    expect(h.creates.length).toBeGreaterThan(0);
  });

  it('passes the squadSeat marker to every Claude worker and the coordinator, and still launches (REQ-7, REQ-15)', async () => {
    const result = await launchTeam('team1', 'p1', seatReq('structured') as never);
    expect(result.ok).toBe(true);
    expect(h.creates).toHaveLength(4);
    expect(h.creates.every((create) => create.squadSeat === true)).toBe(true);
    expect(h.creates.some((create) => create.cohort?.role === 'orchestrator')).toBe(true);
  });
});

describe('Squad seat marker stays off a non-Squad launch (#675, REQ-8, F4)', () => {
  it('launches a real single CLI agent through the host path with no squadSeat marker', async () => {
    h.personas = [persona('solo', { baseProfile: 'codex' })];
    h.creates.length = 0;
    const result = await host.createInteractiveTerminal({ projectId: 'p1', profile: 'codex', personaId: 'solo', cols: 80, rows: 24 } as never);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(h.creates).toHaveLength(1);
    expect(h.creates[0].squadSeat).toBeUndefined();
  });
});

describe('Squad seat marker on restart and restore (#675, REQ-11)', () => {
  it('carries the squadSeat marker when a worker is restored from its capability', async () => {
    const { restoreCapabilityLaunch } = await import('../terminal-restore-launch.js');
    const launch = vi.fn(async () => ({ ok: true as const, value: { id: 's1' } as never }));
    const cohort = { cohortId: 'c1', teamId: 'team1', teamName: 'T', role: 'worker' as const, executionId: 'e1', slotId: '0:w1:0' };
    const capability = { id: 'cap1', sessionId: 's1', request: { projectId: 'p1', cohort }, followUpExecutionId: undefined };
    await restoreCapabilityLaunch({
      capability, reservationId: 'r1', reservations: { consume: () => {}, release: () => {} }, followUp: { claim: async () => {}, release: async () => {}, isClaimed: () => false }, resolveWorktree: async (request: unknown) => ({ ok: true as const, value: request }),
      restorePrincipal: () => ({ kind: 'team', id: 'restore:cap1' }), isTeamWorkerRestore: () => true, launch
    } as never);
    expect(launch).toHaveBeenCalledTimes(1);
    expect((launch.mock.calls[0] as any[])[0].spawnOpts).toMatchObject({ preallocatedSessionId: 's1', squadSeat: true });
  });

  it('carries the squadSeat marker for a restored coordinator seat too (REQ-15)', async () => {
    const { restoreCapabilityLaunch } = await import('../terminal-restore-launch.js');
    const launch = vi.fn(async () => ({ ok: true as const, value: { id: 's2' } as never }));
    const cohort = { cohortId: 'c1', teamId: 'team1', teamName: 'T', role: 'orchestrator' as const, executionId: 'e1', slotId: 'orchestrator:orch' };
    const capability = { id: 'cap2', sessionId: 's2', request: { projectId: 'p1', cohort }, followUpExecutionId: undefined };
    await restoreCapabilityLaunch({
      capability, reservationId: 'r1', reservations: { consume: () => {}, release: () => {} }, followUp: { claim: async () => {}, release: async () => {}, isClaimed: () => false }, resolveWorktree: async (request: unknown) => ({ ok: true as const, value: request }),
      restorePrincipal: () => ({ kind: 'automation', id: 'restore:cap2' }), isTeamWorkerRestore: () => false, launch
    } as never);
    expect((launch.mock.calls[0] as any[])[0].spawnOpts).toMatchObject({ squadSeat: true });
  });

  it('does not mark an orchestrator-child terminal or a restore with no team cohort (REQ-8)', async () => {
    const { restoreCapabilityLaunch } = await import('../terminal-restore-launch.js');
    const run = async (request: Record<string, unknown>) => {
      const launch = vi.fn(async () => ({ ok: true as const, value: { id: 's3' } as never }));
      await restoreCapabilityLaunch({
        capability: { id: 'cap3', sessionId: 's3', request, followUpExecutionId: undefined }, reservationId: 'r1', reservations: { consume: () => {}, release: () => {} }, followUp: { claim: async () => {}, release: async () => {}, isClaimed: () => false },
        resolveWorktree: async (r: unknown) => ({ ok: true as const, value: r }),
        restorePrincipal: () => ({ kind: 'team', id: 'restore:cap3' }), isTeamWorkerRestore: () => true, launch
      } as never);
      return (launch.mock.calls[0] as any[])[0].spawnOpts;
    };
    const child = await run({ projectId: 'p1', cohort: { cohortId: 'c', teamId: 'team1', teamName: 'T', role: 'worker', slotId: 'orchestrator-child:abc' } });
    expect(child?.squadSeat).toBeUndefined();
    const plain = await run({ projectId: 'p1' });
    expect(plain?.squadSeat).toBeUndefined();
  });

  it('carries the squadSeat marker when a worker is restarted', async () => {
    const { relaunchSquadWorker } = await import('../squad-worker-restart.js');
    const cohort = { cohortId: 'c1', teamId: 't', teamName: 'T', role: 'worker' as const, executionId: 'e1', slotId: 's1' };
    const sess = { id: 'w1', projectId: 'p1', title: 'W', profile: 'claude', cwd: projectDir, status: 'running', createdAt: 1, restoreCapabilityId: 'cap1', cohort };
    const capability = { id: 'cap1', sessionId: 'w1', request: { projectId: 'p1', cohort }, followUpExecutionId: undefined };
    const launchAuthorizedTerminal = vi.fn(async () => ({ ok: true as const, value: sess }));
    const deps = {
      getSession: () => sess, getProject: () => ({ path: projectDir, remote: undefined }),
      getExecution: async () => ({ coordinationMode: 'job-team' }), teamLaunchEnabled: () => false,
      restoreCapabilities: { reserve: () => ({ capability, reservationId: 'r1' }), consume: () => {}, release: () => {} },
      followUp: { claim: async () => {}, release: async () => {}, isClaimed: () => false },
      restorePrincipal: () => ({ kind: 'team', id: 'restore:cap1' }), isTeamWorkerRestore: () => true,
      launchAuthorizedTerminal, closeSession: async () => {}, onRelaunched: () => {}
    };
    await relaunchSquadWorker(deps as never, sess as never);
    expect((launchAuthorizedTerminal.mock.calls[0] as any[])[2]).toMatchObject({ preallocatedSessionId: 'w1', squadSeat: true });
  });
});

describe('slotSkillAllowlistFact', () => {
  const { slotSkillAllowlistFact } = host;
  const personas = [{ id: 'r', skills: ['x'] }, { id: 'u' }];
  it('returns the persona allowlist plus always-allowed skills', () => {
    expect(slotSkillAllowlistFact(undefined, personas, 'r', '0:r:0').skillAllowlist).toEqual(expect.arrayContaining(['x', 'zcc-inbox']));
  });
  it('is empty for unrestricted, unknown persona, and lean orchestrator', () => {
    expect(slotSkillAllowlistFact(undefined, personas, 'u', '0:u:0')).toEqual({});
    expect(slotSkillAllowlistFact(undefined, personas, 'nope', '0:n:0')).toEqual({});
    expect(slotSkillAllowlistFact({ leanWorkers: true }, personas, 'u', 'orchestrator:u')).toEqual({});
  });
  it('lean workers restrict worker slots to the always-allowed list', () => {
    expect(slotSkillAllowlistFact({ leanWorkers: true }, personas, 'u', '0:u:0').skillAllowlist).toEqual(['zcc-inbox']);
  });
});

describe('Stop when a session close cannot be verified (#1180)', () => {
  const structuredReq = () => ({
    callerPrincipalId: 'owner', launchRequestId: reqId(),
    slots: SLOT_IDS.map((slotId) => ({ slotId, initialTask: `task ${slotId}` }))
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.stubEnv('ZCC_DATA_DIR', h.root); vi.stubEnv('ZCC_EXECUTION_STORE', 'json'); });

  it('holds the sessions pending under the fault, then abandons and reports them when forced', async () => {
    const req = structuredReq();
    expect((await launchTeam('team1', 'p1', req as never)).ok).toBe(true);
    vi.stubGlobal('__ZCC_TEST_FAULTS__', true);
    vi.stubEnv('ZCC_TEST_FAULT', 'team-close-unverifiable');

    const stuck = await host.cancelTeamLaunch(req.callerPrincipalId, req.launchRequestId);
    expect(stuck).toMatchObject({ ok: true, value: { lifecycleState: 'cancel-pending' } });
    if (!stuck.ok) return;
    expect(stuck.value.pendingSessionIds.length).toBeGreaterThan(0);
    expect(stuck.value.abandonedSessionIds).toBeUndefined();
    // The real session table is untouched: nothing was actually closed.
    expect(h.closed).toEqual([]);

    const forced = await host.cancelTeamLaunch(req.callerPrincipalId, req.launchRequestId, { force: true });
    expect(forced).toMatchObject({ ok: true, value: { pendingSessionIds: [] } });
    if (!forced.ok) return;
    expect(forced.value.abandonedSessionIds).toEqual(expect.arrayContaining(stuck.value.pendingSessionIds));
  });

  it('closes the sessions normally when no fault is injected', async () => {
    const req = structuredReq();
    expect((await launchTeam('team1', 'p1', req as never)).ok).toBe(true);
    const canceled = await host.cancelTeamLaunch(req.callerPrincipalId, req.launchRequestId);
    expect(canceled).toMatchObject({ ok: true });
    if (canceled.ok) expect(canceled.value.abandonedSessionIds).toBeUndefined();
    expect(h.closed.length).toBeGreaterThan(0);
  });
});
