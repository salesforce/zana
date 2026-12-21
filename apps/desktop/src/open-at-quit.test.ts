import { mkdirSync, mkdtempSync, symlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRestoreCapabilityStore, OPEN_AT_QUIT_TTL_MS, type LaunchPermissionIntent } from '@zana-ai/zcc-server/services/launch/restore-capability-store';
import {
  isKeepableCapability,
  isPermissionWidened,
  listOpenAtQuitCandidates,
  OPEN_AT_QUIT_MAX,
  resolveLaunchPermissionIntent,
  resolveRequestFrameworkPersona,
  resolveRequestPersona,
  selectQuitMarks
} from './open-at-quit.js';

const SAFE: LaunchPermissionIntent = { permissionMode: 'default', codexSandbox: 'default', codexApproval: 'default', dangerous: false };

describe('isKeepableCapability / selectQuitMarks', () => {
  const entry = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
    id: 'c', createdAt: 1, request: { projectId: 'p', profile: 'claude', cols: 1, rows: 1, ...over }, ...extra
  }) as never;

  it('excludes missing, worker, scheduled, headless and shell entries', () => {
    expect(isKeepableCapability(undefined)).toBe(false);
    expect(isKeepableCapability(entry({ cohort: { role: 'worker', executionId: 'e' } }))).toBe(false);
    expect(isKeepableCapability(entry({ scheduled: true }))).toBe(false);
    expect(isKeepableCapability(entry({ headless: true }))).toBe(false);
    expect(isKeepableCapability(entry({ profile: 'shell' }))).toBe(false);
    expect(isKeepableCapability(entry({}, { sessionProfile: 'shell' }))).toBe(false);
    expect(isKeepableCapability(entry())).toBe(true);
  });

  it('marks the newest 20 eligible sessions of local registered projects only', () => {
    const store = new Map<string, any>();
    const sessions: Array<{ id: string }> = [];
    for (let i = 0; i < 30; i += 1) {
      store.set(`s${i}`, entry({}, { createdAt: i }));
      sessions.push({ id: `s${i}` });
    }
    store.set('remote', entry({ projectId: 'r' }, { createdAt: 100 }));
    store.set('shell', entry({ profile: 'shell' }, { createdAt: 101 }));
    sessions.push({ id: 'remote' }, { id: 'shell' }, { id: 'unledgered' });
    const marks = selectQuitMarks(sessions, {
      findSession: (id) => store.get(id),
      isLocalRegisteredProject: (id) => id === 'p'
    });
    expect(marks).toHaveLength(OPEN_AT_QUIT_MAX);
    expect(marks[0]).toBe('s29');
    expect(marks).not.toContain('s9');
    expect(marks).not.toContain('remote');
    expect(selectQuitMarks(sessions, { findSession: (id) => store.get(id), isLocalRegisteredProject: () => true, max: 2 })).toEqual(['remote', 's29']);
  });
});

describe('permission intent', () => {
  const request = { profile: 'claude' as const };
  const codexRequest = { profile: 'codex' as const };
  const routing = (byAdapter: Record<string, unknown>) => ({ schemaVersion: 1, byAdapter }) as never;
  it('layers config < project < persona < routing < flags (codex)', () => {
    const intent = resolveLaunchPermissionIntent({
      request: { ...codexRequest, harnessRouting: routing({ codex: { compatibility: { codexSandbox: 'read-only' } } }) },
      config: { defaultCodexSandbox: 'danger-full-access', defaultCodexApproval: 'never' },
      projectSettings: { codexSandbox: 'workspace-write', codexApproval: 'untrusted' },
      persona: { codexApproval: 'on-request' }
    });
    expect(intent).toEqual({ permissionMode: 'default', codexSandbox: 'read-only', codexApproval: 'on-request', dangerous: false });
  });

  it('layers config < project < persona < routing < flags (claude)', () => {
    const intent = resolveLaunchPermissionIntent({
      request: { ...request, harnessRouting: routing({ claude: { compatibility: { permissionMode: 'plan' } } }) },
      config: { defaultPermissionMode: 'bypassPermissions' },
      projectSettings: { permissionMode: 'acceptEdits' }
    });
    expect(intent).toEqual({ permissionMode: 'plan', codexSandbox: 'default', codexApproval: 'default', dangerous: false });
    expect(resolveLaunchPermissionIntent({ request, config: { defaultPermissionMode: 'plan' } }).permissionMode).toBe('plan');
    expect(resolveLaunchPermissionIntent({ request, projectSettings: { permissionMode: 'acceptEdits' }, persona: { permissionMode: 'plan' } }).permissionMode).toBe('plan');
  });

  it('reads only the launch harness family: codex settings and routing never affect a Claude launch', () => {
    const intent = resolveLaunchPermissionIntent({
      request: { ...request, harnessRouting: routing({ codex: { compatibility: { codexSandbox: 'danger-full-access', codexApproval: 'never' } } }) },
      config: { defaultCodexApproval: 'never', defaultCodexSandbox: 'danger-full-access' },
      projectSettings: { codexSandbox: 'danger-full-access', codexApproval: 'never' },
      persona: { codexApproval: 'never' }
    });
    expect(intent).toEqual(SAFE);
    // Claude's `-c` is --continue, and codex flags are not Claude flags.
    expect(resolveLaunchPermissionIntent({ request: { ...request, extraArgs: ['-c', '--permission-mode', 'plan'] } }))
      .toEqual({ ...SAFE, permissionMode: 'plan' });
    // ...and the reverse: Claude permission settings never affect a codex launch.
    expect(resolveLaunchPermissionIntent({
      request: { ...codexRequest, extraArgs: ['--permission-mode', 'bypassPermissions'] },
      config: { defaultPermissionMode: 'bypassPermissions' }
    })).toEqual(SAFE);
  });

  it('models claude and codex profiles (including resumes) and treats every other harness as dangerous', () => {
    for (const profile of ['claude', 'claude-resume', 'codex', 'codex-resume']) {
      expect(resolveLaunchPermissionIntent({ request: { profile: profile as never } }), profile).toEqual(SAFE);
    }
    for (const profile of ['opencode', 'cursor-yolo', 'grok-resume', 'gemini']) {
      expect(resolveLaunchPermissionIntent({ request: { profile: profile as never } }).dangerous, profile).toBe(true);
    }
  });

  it('lets CLI flags override and flags danger', () => {
    expect(resolveLaunchPermissionIntent({ request: { ...request, extraArgs: ['--permission-mode', 'plan', '-s=read-only'] } }))
      .toMatchObject({ permissionMode: 'plan', dangerous: false });
    expect(resolveLaunchPermissionIntent({ request: { ...codexRequest, extraArgs: ['--sandbox=read-only', '-a', 'untrusted'] } }))
      .toMatchObject({ codexSandbox: 'read-only', codexApproval: 'untrusted' });
    expect(resolveLaunchPermissionIntent({ request: { ...codexRequest, extraArgs: ['-s=read-only'] } }))
      .toMatchObject({ codexSandbox: 'read-only', dangerous: false });
    for (const [r, extraArgs] of [[request, ['--dangerously-skip-permissions']], [request, ['--permission-mode=bypassPermissions']],
      [codexRequest, ['-s', 'danger-full-access']], [codexRequest, ['-a', 'never']]] as const) {
      expect(resolveLaunchPermissionIntent({ request: { ...r, extraArgs: [...extraArgs] } }).dangerous).toBe(true);
    }
    expect(resolveLaunchPermissionIntent({ request: { profile: 'claude-yolo' } }).dangerous).toBe(true);
    expect(resolveLaunchPermissionIntent({ request, projectSettings: { permissionMode: 'bypassPermissions' } }).dangerous).toBe(true);
    expect(resolveLaunchPermissionIntent({ request: codexRequest, projectSettings: { codexSandbox: 'danger-full-access' } }).dangerous).toBe(true);
    expect(resolveLaunchPermissionIntent({ request: codexRequest, projectSettings: { codexApproval: 'never' } }).dangerous).toBe(true);
  });

  it('parses codex -c/--config overrides in every form', () => {
    const intent = (extraArgs: string[]) => resolveLaunchPermissionIntent({ request: { ...codexRequest, extraArgs } });
    for (const extraArgs of [
      ['-c', 'sandbox_mode=danger-full-access'], ['-c', 'sandbox_mode="danger-full-access"'],
      ['--config', 'sandbox_mode=danger-full-access'], ['--config=sandbox_mode=danger-full-access'], ['-c=sandbox_mode=danger-full-access']
    ]) expect(intent(extraArgs)).toMatchObject({ codexSandbox: 'danger-full-access', dangerous: true });
    for (const extraArgs of [['-c', 'approval_policy=never'], ['--config', 'approval_policy="never"'], ['--config=approval_policy=never']]) {
      expect(intent(extraArgs)).toMatchObject({ codexApproval: 'never', dangerous: true });
    }
    expect(intent(['-c', 'sandbox_mode=read-only', '--config=approval_policy=untrusted']))
      .toMatchObject({ codexSandbox: 'read-only', codexApproval: 'untrusted', dangerous: false });
    expect(intent(['-c', 'sandbox_workspace_write.network_access=true']).dangerous).toBe(true);
    expect(intent(['-c', 'sandbox_mode']).dangerous).toBe(true);
    expect(intent(['-c', 'model=gpt-5']).dangerous).toBe(false);
    expect(intent(['-c', 'approval_policy=never'])).toMatchObject({ codexApproval: 'never', dangerous: true });
    // Claude's `-c` is --continue: never parsed as a config override.
    expect(resolveLaunchPermissionIntent({ request: { ...request, extraArgs: ['-c', 'sandbox_mode=danger-full-access'] } })).toEqual(SAFE);
  });

  it('treats opaque or permission-affecting flags as dangerous', () => {
    for (const extraArgs of [
      ['--settings', '{"permissions":{"defaultMode":"bypassPermissions"}}'], ['--settings=/tmp/s.json'], ['--profile', 'x'],
      ['--allowedTools', 'Bash'], ['--allowed-tools=Bash'], ['--add-dir', '/'], ['--yolo'], ['--full-auto'],
      ['--dangerously-bypass-approvals-and-sandbox'], ['--allow-dangerously-skip-permissions'], ['--permission-prompt-tool', 'x']
    ]) expect(resolveLaunchPermissionIntent({ request: { ...request, extraArgs } }).dangerous).toBe(true);
  });

  it('feeds AppConfig codex defaults into the intent', () => {
    const request = codexRequest;
    expect(resolveLaunchPermissionIntent({ request, config: { defaultCodexSandbox: 'read-only', defaultCodexApproval: 'untrusted' } }))
      .toMatchObject({ codexSandbox: 'read-only', codexApproval: 'untrusted' });
    expect(resolveLaunchPermissionIntent({ request, config: { defaultCodexSandbox: 'danger-full-access' } }).dangerous).toBe(true);
    expect(resolveLaunchPermissionIntent({ request: { profile: 'claude' }, config: { defaultCodexApproval: 'never' } })).toEqual(SAFE);
    expect(resolveLaunchPermissionIntent({ request, config: { defaultCodexSandbox: 'read-only' }, projectSettings: { codexSandbox: 'workspace-write' } }).codexSandbox)
      .toBe('workspace-write');
  });

  it('resolves the persona the same way launch does (explicit, else framework)', () => {
    const fw = vi.fn((ids: string[], initial: boolean) => ({ id: `fw:${ids.join(',')}:${initial}` }));
    const personas = [{ id: 'a' }];
    expect(resolveRequestPersona({ personaId: 'a', frameworkIds: ['x'] }, personas, fw)).toEqual({ id: 'a' });
    expect(fw).not.toHaveBeenCalled();
    expect(resolveRequestPersona({ frameworkIds: ['x'] }, personas, fw)).toEqual({ id: 'fw:x:true' });
    expect(resolveRequestPersona({ frameworkIds: ['x'], prompt: 'do it' }, personas, fw)).toEqual({ id: 'fw:x:false' });
    expect(resolveRequestPersona({ frameworkIds: ['x'], extraArgs: ['--foo'] }, personas, fw)).toEqual({ id: 'fw:x:false' });
    expect(resolveRequestPersona({}, personas, fw)).toBeUndefined();
    expect(resolveRequestPersona({ frameworkIds: [] }, personas, fw)).toBeUndefined();
    expect(resolveRequestFrameworkPersona({ personaId: 'a', frameworkIds: ['x'] }, fw)).toBeUndefined();
  });

  it('detects widening per field, danger on either side, unknown values and a missing snapshot', () => {
    expect(isPermissionWidened(SAFE, SAFE)).toBe(false);
    expect(isPermissionWidened(undefined, SAFE)).toBe(true);
    expect(isPermissionWidened({ ...SAFE, permissionMode: 'acceptEdits' }, SAFE)).toBe(false);
    expect(isPermissionWidened(SAFE, { ...SAFE, permissionMode: 'acceptEdits' })).toBe(true);
    expect(isPermissionWidened(SAFE, { ...SAFE, codexSandbox: 'danger-full-access' })).toBe(true);
    expect(isPermissionWidened({ ...SAFE, codexSandbox: 'read-only' }, { ...SAFE, codexSandbox: 'workspace-write' })).toBe(true);
    expect(isPermissionWidened({ ...SAFE, codexApproval: 'untrusted' }, { ...SAFE, codexApproval: 'on-request' })).toBe(true);
    expect(isPermissionWidened(SAFE, { ...SAFE, codexApproval: 'never' })).toBe(true);
    expect(isPermissionWidened(SAFE, { ...SAFE, permissionMode: 'weird' })).toBe(true);
    // Unknown values fail closed on either side or both, in every rank table.
    for (const field of ['permissionMode', 'codexSandbox', 'codexApproval'] as const) {
      expect(isPermissionWidened({ ...SAFE, [field]: 'weird' }, SAFE), `${field} stored`).toBe(true);
      expect(isPermissionWidened(SAFE, { ...SAFE, [field]: 'weird' }), `${field} current`).toBe(true);
      expect(isPermissionWidened({ ...SAFE, [field]: 'weird' }, { ...SAFE, [field]: 'weird' }), `${field} equal`).toBe(true);
    }
    expect(isPermissionWidened(SAFE, { ...SAFE, permissionMode: 'toString' })).toBe(true);
    expect(isPermissionWidened({ ...SAFE, dangerous: true }, SAFE)).toBe(true);
    expect(isPermissionWidened(SAFE, { ...SAFE, dangerous: true })).toBe(true);
  });
});

describe('listOpenAtQuitCandidates', () => {
  let root: string;
  let ledger: ReturnType<typeof createRestoreCapabilityStore>;
  let clock = 1_000_000;
  let projects: any[];
  let live: string[];
  let current: LaunchPermissionIntent;
  let approval: 'review' | 'direct' | undefined;
  let mode: boolean;
  let trusted: (p: string) => boolean;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'oaq-')));
    mkdirSync(join(root, 'proj'));
    ledger = createRestoreCapabilityStore({ filePath: join(root, 'ledger.json') });
    projects = [{ id: 'p', name: 'P', path: join(root, 'proj') }];
    live = [];
    current = SAFE;
    approval = 'direct';
    mode = true;
    trusted = () => false;
    clock = 1_000_000;
  });

  const add = (id: string, over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}, marked = true) => {
    ledger.put({
      id, sessionId: `${id}-s`, sessionProfile: 'claude', sessionTitle: `T-${id}`, createdAt: Number(id.replace(/\D/g, '') || 1),
      request: { projectId: 'p', profile: 'claude', cols: 1, rows: 1, resumeSessionId: `conv-${id}`, ...over },
      permissionIntent: SAFE,
      ...extra
    } as never);
    ledger.markExited(`${id}-s`, clock, marked ? { kept: true, openAtQuit: clock } : { kept: true });
  };
  const run = () => listOpenAtQuitCandidates({
    ledger,
    isCliFriendlyMode: () => mode,
    listProjects: () => projects,
    liveSessionIds: () => live,
    resolveCurrentIntent: async () => current,
    launchApproval: async () => approval,
    isWithinTrustedWorkspace: (p) => trusted(p),
    now: () => clock
  });

  it('returns candidates oldest first with no request body and holds them pending', async () => {
    add('c2'); add('c1'); add('c3');
    const out = await run();
    expect(out.candidates.map((c) => c.capabilityId)).toEqual(['c1', 'c2', 'c3']);
    expect(out.candidates[0]).toEqual({ capabilityId: 'c1', projectId: 'p', title: 'T-c1', profile: 'claude' });
    expect(out).toMatchObject({ skippedNoSession: 0, skippedOther: 0, removedProject: 0, skipped: [] });
    expect(ledger.pendingOpenAtQuit.has('c1')).toBe(true);
    expect(ledger.get('c1')?.openAtQuit).toBeDefined();
  });

  it('mode off clears every marker and returns nothing', async () => {
    add('c1'); mode = false;
    expect((await run()).candidates).toEqual([]);
    expect(ledger.get('c1')?.openAtQuit).toBeUndefined();
  });

  it('counts a removed project and clears its marker', async () => {
    add('c1', { projectId: 'gone' });
    const out = await run();
    expect(out.removedProject).toBe(1);
    expect(ledger.get('c1')?.openAtQuit).toBeUndefined();
  });

  it('skips remote projects, workers, and clears silently when not keepable', async () => {
    projects[0].remote = { host: 'h' };
    add('c1');
    expect(await run()).toMatchObject({ candidates: [], skippedOther: 1, skipped: [{ capabilityId: 'c1', reason: 'unavailable' }] });
    delete projects[0].remote;
    add('c2', { scheduled: true });
    add('c3', { cohort: { role: 'worker', executionId: 'e' } });
    const out = await run();
    expect(out.candidates).toEqual([]);
    expect(ledger.get('c2')?.openAtQuit).toBeUndefined();
    expect(ledger.get('c3')?.openAtQuit).toBeUndefined();
  });

  it('counts an agent with no conversation id as skippedNoSession', async () => {
    add('c1', { resumeSessionId: undefined });
    expect(await run()).toMatchObject({ skippedNoSession: 1, skipped: [{ capabilityId: 'c1', reason: 'no-session' }] });
  });

  it('skips a conversation that is already live, silently', async () => {
    add('c1');
    ledger.put({ id: 'live-cap', sessionId: 'live-s', createdAt: 5, request: { projectId: 'p', profile: 'claude', cols: 1, rows: 1, resumeSessionId: 'conv-c1' } } as never);
    live = ['live-s'];
    const out = await run();
    expect(out.candidates).toEqual([]);
    expect(out.skipped).toEqual([]);
    expect(ledger.get('c1')?.openAtQuit).toBeUndefined();
  });

  it('keeps one entry per conversation and caps at 20 newest', async () => {
    add('c1', { resumeSessionId: 'same' });
    add('c2', { resumeSessionId: 'same' });
    for (let i = 3; i < 30; i += 1) add(`c${i}`);
    const out = await run();
    expect(out.candidates).toHaveLength(20);
    const ids = out.candidates.map((c) => c.capabilityId);
    expect(ids).not.toContain('c1');
    expect(ids).toContain('c29');
    expect(ids[0]).toBe('c10');
    expect(ledger.get('c3')?.openAtQuit).toBeUndefined();
  });

  it('ignores and clears an expired marker', async () => {
    add('c1');
    clock += OPEN_AT_QUIT_TTL_MS + 1;
    expect((await run()).candidates).toEqual([]);
    expect(ledger.get('c1')?.openAtQuit).toBeUndefined();
  });

  it('applies the folder rule: inside project ok, symlink escape, missing, isolation request, trusted workspace', async () => {
    mkdirSync(join(root, 'proj', 'sub'));
    mkdirSync(join(root, 'outside'));
    // A junction needs no privilege on Windows and behaves like a directory symlink elsewhere.
    symlinkSync(join(root, 'outside'), join(root, 'proj', 'link'), process.platform === 'win32' ? 'junction' : undefined);
    add('c1', { cwd: join(root, 'proj', 'sub') });
    add('c2', { cwd: join(root, 'proj', 'link') });
    add('c3', { cwd: join(root, 'proj', 'missing') });
    add('c4', { worktree: true });
    add('c5', { cwd: join(root, 'outside') });
    const out = await run();
    expect(out.candidates.map((c) => c.capabilityId)).toEqual(['c1']);
    expect(out.skipped.map((s) => s.reason)).toEqual(['folder-unavailable', 'folder-unavailable', 'folder-unavailable', 'folder-unavailable']);
    trusted = (p) => p === join(root, 'outside');
    add('c6', { cwd: join(root, 'outside') }, {}, true);
    expect((await run()).candidates.map((c) => c.capabilityId)).toEqual(['c1', 'c6']);
  });

  it('skips approval-required projects and Squad members', async () => {
    add('c1'); add('c2', { cohort: { role: 'orchestrator', executionId: 'e', teamId: 't' } });
    approval = 'review';
    expect((await run()).skipped.map((s) => s.reason)).toEqual(['needs-approval', 'needs-approval']);
    add('c3'); add('c4', { cohort: { role: 'orchestrator', teamId: 't' } });
    approval = 'direct';
    const out = await run();
    expect(out.candidates.map((c) => c.capabilityId)).toEqual(['c3']);
    expect(out.skipped).toEqual([{ capabilityId: 'c4', reason: 'needs-approval' }]);
    approval = undefined;
    add('c5');
    expect((await run()).skipped.map((s) => s.capabilityId)).toEqual(['c3', 'c5']);
  });

  it('skips when current permissions are broader or the snapshot is missing', async () => {
    add('c1'); add('c2', {}, { permissionIntent: undefined });
    current = { ...SAFE, permissionMode: 'acceptEdits' };
    const out = await run();
    expect(out.candidates).toEqual([]);
    expect(out.skipped.map((s) => s.reason)).toEqual(['permissions-broader', 'permissions-broader']);
    expect(out.skippedOther).toBe(2);
  });

  it('uses node realpath by default', async () => {
    add('c1');
    const out = await listOpenAtQuitCandidates({
      ledger, isCliFriendlyMode: () => true, listProjects: () => projects, liveSessionIds: () => [],
      resolveCurrentIntent: async () => SAFE, launchApproval: async () => 'direct', isWithinTrustedWorkspace: () => false, now: () => clock
    });
    expect(out.candidates).toHaveLength(1);
  });
});
