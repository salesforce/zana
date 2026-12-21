import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (...args: any[]) => any>();
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn(), on: vi.fn() }, app: { getPath: () => '/tmp' } }));
vi.mock('./shared-product-registration.js', () => ({
  productHandle: (channel: string, handler: (...args: any[]) => any) => { handlers.set(channel, handler); },
  safeProductHandle: (channel: string, handler: (...args: any[]) => any) => { handlers.set(channel, handler); }
}));
const projects: any[] = [];
vi.mock('@zana-ai/zcc-server/services/projects/store', () => ({ store: { listProjects: () => projects, getConfig: () => ({}) } }));
vi.mock('@zana-ai/zcc-host-daemon/tmux', () => ({ listLocalTmuxSessionIds: vi.fn(), verifyTmux: vi.fn() }));
const conversationKey = vi.hoisted(() => vi.fn((_c: any): string | undefined => undefined));
vi.mock('@zana-ai/zcc-host-daemon/remembered-sessions', () => ({ listRememberedTombstones: vi.fn(), capabilityConversationKey: conversationKey }));
// Real gate by default; a test can force the skip reason the gate reports (some reasons are only
// produced by the lister, never by the restore-time gate itself).
const gate = vi.hoisted(() => ({ override: undefined as undefined | ((...args: any[]) => Promise<unknown>) }));
vi.mock('../open-at-quit.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../open-at-quit.js')>();
  return { ...real, unattendedSkipReason: (...args: Parameters<typeof real.unattendedSkipReason>) => (gate.override ? gate.override(...args) : real.unattendedSkipReason(...args)) };
});
vi.mock('@zana-ai/zcc-host-daemon/harness/cli-plan-watch', () => ({ CliPlanWatcher: class { onSessionExit() {} } }));

import { IPC } from '@zana-ai/zcc-desktop-contract';
import { bindIpcCtx } from './ctx.js';
import { registerTerminalsIpc } from './terminals.js';
import { squadWorktreeHasActiveFollowUp, restoreSquadWorktreeFollowUp, releaseSquadWorktreeFollowUp } from '../squad-worktree-lifecycle.js';

const capability = {
  id: 'cap-1',
  request: { projectId: 'p1', profile: 'claude', cols: 80, rows: 24 },
  sessionId: 'sess-h',
  remoteTmuxId: 'cc-sess-h',
  followUpExecutionId: 'exec-h',
  createdAt: 1
};

function bind(launch: ReturnType<typeof vi.fn>, extra: Record<string, unknown> = {}) {
  const restoreCapabilities = {
    get: vi.fn(() => capability),
    reserve: vi.fn(() => ({ capability, reservationId: 'res' })),
    consume: vi.fn(),
    release: vi.fn(),
    findExitedSession: vi.fn(),
    findSession: vi.fn((id: string) => (id === 'live-1' ? { id: 'live-cap' } : undefined)),
    clearOpenAtQuit: vi.fn(),
    pendingOpenAtQuit: { remove: vi.fn(), has: vi.fn(() => false) }
  };
  bindIpcCtx({
    ptys: { on: vi.fn(), listAll: () => [{ id: 'sess-h' }, { id: 'live-1' }] },
    safeSend: vi.fn(),
    restoreCapabilities,
    restoreSquadWorktreeFollowUpClaim: async (c: typeof capability) => restoreSquadWorktreeFollowUp(c.followUpExecutionId, c.sessionId),
    resolveWorktreeForRequest: async (r: unknown) => ({ ok: true, value: r }),
    restorePrincipal: () => ({ kind: 'interactive-user', id: 'restore:cap-1' }),
    isTeamWorkerRestore: () => false,
    launchAuthorizedTerminal: launch,
    getAuthoritativeProjectSettings: async () => ({ launchApproval: 'direct' }),
    personas: { list: () => [] },
    resolveFrameworkPersona: () => undefined,
    ...extra
  } as never);
  registerTerminalsIpc();
  return restoreCapabilities;
}

describe('terminals restore / reconnect handlers', () => {
  beforeEach(() => {
    handlers.clear();
    conversationKey.mockReset().mockReturnValue(undefined);
    releaseSquadWorktreeFollowUp('exec-h', 'sess-h');
    projects.length = 0;
    gate.override = undefined;
  });

  it('restore: failed follow-up launch releases the claim, retry succeeds', async () => {
    const launch = vi.fn()
      .mockResolvedValueOnce({ ok: false, code: 'SPAWN', message: 'nope' })
      .mockResolvedValueOnce({ ok: true, value: { id: 'sess-h' } });
    const caps = bind(launch);
    const restore = handlers.get(IPC.terminals.restore)!;
    expect((await restore({ capabilityId: 'cap-1' })).ok).toBe(false);
    expect(squadWorktreeHasActiveFollowUp('exec-h')).toBe(false);
    expect(caps.release).toHaveBeenCalledWith('cap-1', 'res');
    expect((await restore({ capabilityId: 'cap-1' })).ok).toBe(true);
    expect(caps.consume).toHaveBeenCalledWith('cap-1', 'res');
    expect(launch).toHaveBeenLastCalledWith(
      capability.request,
      { kind: 'interactive-user', id: 'restore:cap-1' },
      { preallocatedSessionId: 'sess-h', retainWorktree: true },
      undefined, undefined, undefined, undefined, undefined, false, undefined, 'exec-h'
    );
  });

  describe('open-at-quit pending relaunch re-checks the unattended gate', () => {
    const safe = { permissionMode: 'default', codexSandbox: 'default', codexApproval: 'default', dangerous: false };
    const pend = (caps: ReturnType<typeof bind>) => { (caps.pendingOpenAtQuit.has as any).mockReturnValue(true); };

    it('launches when still direct and not widened', async () => {
      projects.push({ id: 'p1' });
      const launch = vi.fn().mockResolvedValue({ ok: true, value: { id: 'sess-h' } });
      const caps = bind(launch);
      (capability as any).permissionIntent = safe;
      pend(caps);
      expect((await handlers.get(IPC.terminals.restore)!({ capabilityId: 'cap-1' })).ok).toBe(true);
      expect(launch).toHaveBeenCalled();
      delete (capability as any).permissionIntent;
    });

    it('denies, releases and clears the marker when permissions widened since listing', async () => {
      projects.push({ id: 'p1' });
      const launch = vi.fn();
      const caps = bind(launch, { getAuthoritativeProjectSettings: async () => ({ launchApproval: 'direct', permissionMode: 'bypassPermissions' }) });
      (capability as any).permissionIntent = safe;
      pend(caps);
      const out = await handlers.get(IPC.terminals.restore)!({ capabilityId: 'cap-1' });
      expect(out).toMatchObject({ ok: false, code: 'DENIED' });
      expect(out.message).toContain('broader');
      expect(launch).not.toHaveBeenCalled();
      expect(caps.release).toHaveBeenCalledWith('cap-1', 'res');
      expect(caps.clearOpenAtQuit).toHaveBeenCalledWith('cap-1');
      expect(caps.pendingOpenAtQuit.remove).toHaveBeenCalledWith('cap-1');
      delete (capability as any).permissionIntent;
    });

    it('denies when the project now requires approval', async () => {
      projects.push({ id: 'p1' });
      (capability as any).permissionIntent = safe;
      const launch = vi.fn();
      const caps = bind(launch, { getAuthoritativeProjectSettings: async () => ({ launchApproval: 'review' }) });
      pend(caps);
      const out = await handlers.get(IPC.terminals.restore)!({ capabilityId: 'cap-1' });
      expect(out).toEqual({ ok: false, code: 'DENIED', message: 'not relaunched: this project needs approval before launching' });
      expect(launch).not.toHaveBeenCalled();
      delete (capability as any).permissionIntent;
    });

    it.each([
      ['folder-unavailable', 'not relaunched: its working folder is no longer available'],
      ['some-future-reason', 'not relaunched: it could not be reopened']
    ])('gives the matching message for the %s reason', async (reason, message) => {
      projects.push({ id: 'p1' });
      const launch = vi.fn();
      const caps = bind(launch);
      pend(caps);
      gate.override = async () => reason;
      const out = await handlers.get(IPC.terminals.restore)!({ capabilityId: 'cap-1' });
      expect(out).toEqual({ ok: false, code: 'DENIED', message });
      expect(launch).not.toHaveBeenCalled();
      expect(caps.release).toHaveBeenCalledWith('cap-1', 'res');
      expect(caps.clearOpenAtQuit).toHaveBeenCalledWith('cap-1');
    });

    it('says it could not be reopened when the project is gone', async () => {
      (capability as any).permissionIntent = safe;
      const launch = vi.fn();
      pend(bind(launch));
      const out = await handlers.get(IPC.terminals.restore)!({ capabilityId: 'cap-1' });
      expect(out).toEqual({ ok: false, code: 'DENIED', message: 'not relaunched: it could not be reopened' });
      expect(launch).not.toHaveBeenCalled();
      delete (capability as any).permissionIntent;
    });

    it('says it could not be reopened when the gate itself throws', async () => {
      projects.push({ id: 'p1' });
      const launch = vi.fn();
      pend(bind(launch));
      gate.override = async () => { throw new Error('settings unreadable'); };
      const out = await handlers.get(IPC.terminals.restore)!({ capabilityId: 'cap-1' });
      expect(out).toEqual({ ok: false, code: 'DENIED', message: 'not relaunched: it could not be reopened' });
      expect(launch).not.toHaveBeenCalled();
    });
  });

  it('restore: thrown launch releases the claim and rethrows', async () => {
    bind(vi.fn().mockRejectedValue(new Error('crash')));
    await expect(handlers.get(IPC.terminals.restore)!({ capabilityId: 'cap-1' })).rejects.toThrow('crash');
    expect(squadWorktreeHasActiveFollowUp('exec-h')).toBe(false);
  });

  it('restore: unknown capability and missing legacy request are denied', async () => {
    const caps = bind(vi.fn());
    caps.reserve.mockReturnValue(undefined as never);
    const restore = handlers.get(IPC.terminals.restore)!;
    expect((await restore({ capabilityId: 'gone' })).code).toBe('DENIED');
    expect((await restore({})).code).toBe('DENIED');
  });

  it('reconnect: failed launch releases claim and reservation; retry succeeds', async () => {
    projects.push({ id: 'p1', remote: true });
    const launch = vi.fn()
      .mockResolvedValueOnce({ ok: false, code: 'SPAWN', message: 'nope' })
      .mockResolvedValueOnce({ ok: true, value: { id: 'sess-h' } });
    const caps = bind(launch);
    const reconnect = handlers.get(IPC.terminals.reconnectRemote)!;
    expect((await reconnect({ capabilityId: 'cap-1' })).ok).toBe(false);
    expect(squadWorktreeHasActiveFollowUp('exec-h')).toBe(false);
    expect(caps.release).toHaveBeenCalledWith('cap-1', 'res');
    expect((await reconnect({ capabilityId: 'cap-1' })).ok).toBe(true);
    expect(launch.mock.calls[1][2]).toEqual({ reconnectTmuxId: 'cc-sess-h', resume: true, retainWorktree: true });
  });

  it('reconnect: refuses non-remote project before claiming', async () => {
    projects.push({ id: 'p1', remote: false });
    const launch = vi.fn();
    bind(launch);
    const result = await handlers.get(IPC.terminals.reconnectRemote)!({ capabilityId: 'cap-1' });
    expect(result.code).toBe('NOT_FOUND');
    expect(launch).not.toHaveBeenCalled();
    expect(squadWorktreeHasActiveFollowUp('exec-h')).toBe(false);
  });

  it('refuses to restore a Squad worker capability outside its run', async () => {
    const launch = vi.fn();
    const restoreCapabilities = bind(launch);
    (restoreCapabilities as any).get = vi.fn(() => ({ request: { cohort: { role: 'worker', executionId: 'e1' } } }));
    const out = await handlers.get(IPC.terminals.restore)!({ capabilityId: 'cap-1' });
    expect(out).toMatchObject({ ok: false, code: 'DENIED' });
    expect(restoreCapabilities.reserve).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
  });

  it('refuses a legacy restore request that carries a worker cohort', async () => {
    const launch = vi.fn();
    bind(launch);
    const out = await handlers.get(IPC.terminals.restore)!({
      legacyRequest: { projectId: 'p1', profile: 'claude', cols: 80, rows: 24, cohort: { role: 'worker', executionId: 'e1' } }
    });
    expect(out).toMatchObject({ ok: false, code: 'DENIED' });
    expect(launch).not.toHaveBeenCalled();
  });

  it('fails closed when the capability store cannot look a capability up', async () => {
    const launch = vi.fn();
    const caps = bind(launch);
    delete (caps as any).get;
    const out = await handlers.get(IPC.terminals.restore)!({ capabilityId: 'cap-1' });
    expect(out).toMatchObject({ ok: false, code: 'DENIED' });
    expect(caps.reserve).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
  });

  describe('open-at-quit bookkeeping (#855)', () => {
    it('clears the marker and pending hold when the restore is consumed', async () => {
      const caps = bind(vi.fn().mockResolvedValue({ ok: true, value: { id: 'sess-h' } }));
      expect((await handlers.get(IPC.terminals.restore)!({ capabilityId: 'cap-1' })).ok).toBe(true);
      expect(caps.clearOpenAtQuit).toHaveBeenCalledWith('cap-1');
      expect(caps.pendingOpenAtQuit.remove).toHaveBeenCalledWith('cap-1');
    });

    it('clears the marker on a failed or thrown launch', async () => {
      const caps = bind(vi.fn().mockResolvedValueOnce({ ok: false, code: 'X', message: 'no' }).mockRejectedValueOnce(new Error('boom')));
      const restore = handlers.get(IPC.terminals.restore)!;
      expect((await restore({ capabilityId: 'cap-1' })).ok).toBe(false);
      await expect(restore({ capabilityId: 'cap-1' })).rejects.toThrow('boom');
      expect(caps.clearOpenAtQuit).toHaveBeenCalledTimes(2);
      expect(caps.pendingOpenAtQuit.remove).toHaveBeenCalledTimes(2);
    });

    it('refuses to relaunch a conversation another live session already shows', async () => {
      conversationKey.mockImplementation((c: any) => (c?.id === 'live-cap' || c?.id === 'cap-1' ? 'p1\0conv' : undefined));
      const launch = vi.fn();
      const caps = bind(launch);
      const out = await handlers.get(IPC.terminals.restore)!({ capabilityId: 'cap-1' });
      expect(out).toMatchObject({ ok: false, code: 'DENIED' });
      expect(launch).not.toHaveBeenCalled();
      expect(caps.release).toHaveBeenCalledWith('cap-1', 'res');
      expect(caps.clearOpenAtQuit).toHaveBeenCalledWith('cap-1');
    });

    it('ignores its own preallocated live session when deduping', async () => {
      conversationKey.mockImplementation((c: any) => (c?.id === 'cap-1' ? 'p1\0conv' : undefined));
      const launch = vi.fn().mockResolvedValue({ ok: true, value: { id: 'sess-h' } });
      bind(launch);
      expect((await handlers.get(IPC.terminals.restore)!({ capabilityId: 'cap-1' })).ok).toBe(true);
    });
  });
});
