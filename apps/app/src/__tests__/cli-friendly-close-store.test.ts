// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KEPT_FINISHED_CLI_CAP, type TerminalSession } from '@zana-ai/zcc-domain/product';

const h = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  onConfig: null as null | ((next: Record<string, unknown>) => void),
  close: null as unknown as ReturnType<typeof vi.fn>
}));
vi.mock('../lib/app-surface.js', () => ({ hasDesktopBridge: () => true }));
vi.mock('../lib/product-client.js', () => ({ product: new Proxy({}, { get: (_target, group) => new Proxy({}, {
  get: (_target, method) => {
    if (group === 'terminals' && method === 'close') return (...args: unknown[]) => h.close(...args);
    if (method === 'groups') return { list: async () => [], onChanged: () => () => {} };
    if (group === 'config' && method === 'get') return async () => h.config;
    if (group === 'config' && method === 'onChanged') return (fn: (next: Record<string, unknown>) => void) => { h.onConfig = fn; return () => {}; };
    if (group === 'git' && method === 'status') return async () => { throw new Error('no git'); };
    if (String(method).startsWith('on')) return () => () => {};
    if (method === 'history') return async () => ({ entries: [] });
    if (method === 'getReadState') return async () => ({ readIds: {}, migratedFromLocalStorage: true });
    if (method === 'consumeWhatsNew') return async () => null;
    return async () => [];
  }
}) }) }));
import { useData, useUi, startKeptFinishedSweep, stopKeptFinishedSweep } from '../store.js';

const PID = 'project-1';
function session(id: string, over: Partial<TerminalSession> = {}): TerminalSession {
  return { id, projectId: PID, title: id, profile: 'claude', cwd: '/tmp/p', status: 'running', createdAt: 1, ...over } as TerminalSession;
}
const ids = () => (useData.getState().terminals[PID] ?? []).map((t) => t.id);
const row = (id: string) => (useData.getState().terminals[PID] ?? []).find((t) => t.id === id);

beforeEach(() => {
  h.close = vi.fn().mockResolvedValue(true);
  useData.setState({
    projects: [{ id: PID, name: 'P', path: '/tmp/p', createdAt: 1, lastActiveAt: 1 }],
    terminals: { [PID]: [session('a'), session('b')] },
    closedTabs: {},
    detachedStack: {},
    cliFriendlyModeEnabled: false,
    cliFinishedRetention: undefined
  });
  useUi.setState({ toasts: [], selectedTabId: { [PID]: 'a' } });
});
afterEach(() => vi.restoreAllMocks());

describe('closeTerminal with keepFinished', () => {
  it('keeps the card as exited and asks main to keep it resumable when the setting is on', async () => {
    useData.setState({ cliFriendlyModeEnabled: true });
    await useData.getState().closeTerminal('a', PID, { keepFinished: true });
    expect(h.close).toHaveBeenCalledWith('a', { keepResumable: true });
    expect(ids()).toEqual(['a', 'b']);
    expect(row('a')?.status).toBe('exited');
    expect(row('a')?.finishedAt).toEqual(expect.any(Number));
    expect(row('b')?.status).toBe('running');
    // No reopen-closed-tab entry for a kept card.
    expect(useData.getState().closedTabs[PID] ?? []).toEqual([]);
  });

  it('leaves the card live and toasts when the process could not be stopped', async () => {
    useData.setState({ cliFriendlyModeEnabled: true });
    h.close.mockResolvedValue(false);
    await useData.getState().closeTerminal('a', PID, { keepFinished: true });
    expect(row('a')?.status).not.toBe('exited');
    expect(ids()).toContain('a');
    expect(useUi.getState().toasts.at(-1)?.message).toMatch(/may still be running/);
  });

  it('leaves the card live when the close call rejects', async () => {
    useData.setState({ cliFriendlyModeEnabled: true });
    h.close.mockRejectedValue(new Error('ipc'));
    await useData.getState().closeTerminal('a', PID, { keepFinished: true });
    expect(row('a')?.status).not.toBe('exited');
    expect(ids()).toContain('a');
  });

  it('removes the card and sends no options when the setting is off', async () => {
    await useData.getState().closeTerminal('a', PID, { keepFinished: true });
    expect(h.close).toHaveBeenCalledWith('a', undefined);
    expect(ids()).toEqual(['b']);
  });

  it('removes the card when the flag is absent, even with the setting on', async () => {
    useData.setState({ cliFriendlyModeEnabled: true });
    await useData.getState().closeTerminal('a', PID);
    expect(h.close).toHaveBeenCalledWith('a', undefined);
    expect(ids()).toEqual(['b']);
  });

  it('does not keep a scheduled run', async () => {
    useData.setState({ cliFriendlyModeEnabled: true, terminals: { [PID]: [session('s', { scheduled: true } as never)] } });
    await useData.getState().closeTerminal('s', PID, { keepFinished: true });
    expect(h.close).toHaveBeenCalledWith('s', undefined);
    expect(ids()).toEqual([]);
  });

  it('does not keep an already-exited card', async () => {
    useData.setState({ cliFriendlyModeEnabled: true, terminals: { [PID]: [session('x', { status: 'exited' })] } });
    await useData.getState().closeTerminal('x', PID, { keepFinished: true });
    expect(h.close).toHaveBeenCalledWith('x', undefined);
    expect(ids()).toEqual([]);
  });

  it('drops the oldest finished cards beyond the cap and leaves running ones', async () => {
    const finished = Array.from({ length: KEPT_FINISHED_CLI_CAP }, (_, i) => session(`old-${i}`, { status: 'exited', finishedAt: 100 + i } as never));
    useData.setState({ cliFriendlyModeEnabled: true, terminals: { [PID]: [...finished, session('live'), session('live2')] } });
    await useData.getState().closeTerminal('live', PID, { keepFinished: true });
    // 51 finished -> the single oldest is dropped.
    expect(row('old-0')).toBeUndefined();
    expect(row('old-1')).toBeDefined();
    expect(row('live')?.status).toBe('exited');
    expect(row('live2')?.status).toBe('running');
    expect((useData.getState().terminals[PID]).filter((t) => t.status === 'exited')).toHaveLength(KEPT_FINISHED_CLI_CAP);
  });
});

describe('kept-card trim set', () => {
  it('counts only finished CLI agents, not shells, scheduled runs or Squad members', async () => {
    const keepers = Array.from({ length: KEPT_FINISHED_CLI_CAP }, (_, i) => session(`k-${i}`, { status: 'exited', finishedAt: 100 + i } as never));
    const others = [
      session('sh', { status: 'exited', finishedAt: 1, profile: 'shell' } as never),
      session('sc', { status: 'exited', finishedAt: 2, scheduled: true } as never),
      session('co', { status: 'exited', finishedAt: 3, cohort: { role: 'worker', executionId: 'e1' } } as never)
    ];
    useData.setState({ cliFriendlyModeEnabled: true, terminals: { [PID]: [...others, ...keepers, session('live')] } });
    await useData.getState().closeTerminal('live', PID, { keepFinished: true });
    expect(row('k-0')).toBeUndefined();
    for (const id of ['sh', 'sc', 'co']) expect(row(id)).toBeDefined();
  });
});

describe('cliFriendlyModeEnabled mirror', () => {
  it.each([[undefined, false], [false, false], ['true', false], [1, false], [true, true]] as const)(
    'hydrates from %s to %s', async (stored, expected) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      h.config = { walkthroughCompleted: true, setupDismissed: true, ...(stored === undefined ? {} : { cliFriendlyModeEnabled: stored }) };
      await useData.getState().init();
      expect(useData.getState().cliFriendlyModeEnabled).toBe(expected);
    });

  it('follows config changes and the setter', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    h.config = { walkthroughCompleted: true, setupDismissed: true };
    await useData.getState().init();
    h.onConfig!({ walkthroughCompleted: true, setupDismissed: true, cliFriendlyModeEnabled: true });
    expect(useData.getState().cliFriendlyModeEnabled).toBe(true);
    h.onConfig!({ walkthroughCompleted: true, setupDismissed: true });
    expect(useData.getState().cliFriendlyModeEnabled).toBe(false);
    useData.getState().setCliFriendlyModeEnabled(true);
    expect(useData.getState().cliFriendlyModeEnabled).toBe(true);
  });
});

describe('closeIdleAgents keepFinished (single-card Close with follow-up)', () => {
  beforeEach(() => {
    useData.setState({ closeWrapUpEnabled: false });
  });

  it('keeps the card as exited when keepFinished is passed and the setting is on', async () => {
    useData.setState({ cliFriendlyModeEnabled: true });
    const res = await useData.getState().closeIdleAgents(PID, ['a'], false, { force: true, keepFinished: true });
    expect(res.closed).toBe(1);
    expect(h.close).toHaveBeenCalledWith('a', { keepResumable: true });
    expect(row('a')?.status).toBe('exited');
  });

  it('removes the card without the flag (bulk close) even with the setting on', async () => {
    useData.setState({ cliFriendlyModeEnabled: true });
    await useData.getState().closeIdleAgents(PID, ['a'], false, { force: true });
    expect(h.close).toHaveBeenCalledWith('a', undefined);
    expect(ids()).toEqual(['b']);
  });

  it('removes the card when keepFinished is passed but the setting is off', async () => {
    await useData.getState().closeIdleAgents(PID, ['a'], false, { force: true, keepFinished: true });
    expect(ids()).toEqual(['b']);
  });
});

describe('kept-finished retention sweep (#854)', () => {
  it('the 10-minute timer expires aged cards once registered', async () => {
    vi.useFakeTimers();
    try {
      const day = 86_400_000;
      h.config = { version: 1, cliFriendlyModeEnabled: true, cliFinishedRetention: { maxCount: 50, maxAgeDays: 1 } };
      stopKeptFinishedSweep(); // drop any timer an earlier test registered
      startKeptFinishedSweep();
      startKeptFinishedSweep(); // idempotent
      useData.getState().setCliFinishedRetention({ maxCount: 50, maxAgeDays: 1 });
      expect(useData.getState().cliFinishedRetention).toEqual({ maxCount: 50, maxAgeDays: 1 });
      const now = Date.now();
      useData.setState({ terminals: { [PID]: [
        session('a', { status: 'exited', remembered: true, finishedAt: now - day + 5 * 60_000 }),
        session('b', { status: 'exited', remembered: true, finishedAt: now })
      ] } });
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(ids()).toEqual(['b']);
      useData.getState().setCliFinishedRetention({ maxCount: 0 });
      expect(ids()).toEqual([]);
      window.dispatchEvent(new Event('pagehide'));
      useData.setState({ terminals: { [PID]: [session('c', { status: 'exited', remembered: true, finishedAt: 1 })] } });
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(ids()).toEqual(['c']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a card with no finishedAt is never aged out, but still counts toward the cap', () => {
    useData.setState({ cliFriendlyModeEnabled: true });
    useData.getState().setCliFinishedRetention({ maxCount: 50, maxAgeDays: 1 });
    useData.setState({ terminals: { [PID]: [session('u', { status: 'exited', remembered: true, finishedAt: undefined })] } });
    useData.getState().setCliFinishedRetention({ maxCount: 50, maxAgeDays: 2 });
    expect(ids()).toEqual(['u']);
    useData.getState().setCliFinishedRetention({ maxCount: 0 });
    expect(ids()).toEqual([]);
  });
});
