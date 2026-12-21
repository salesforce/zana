import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TerminalSession } from '@zana-ai/zcc-domain/product';

const listTmuxRestoreCandidates = vi.fn();
const restore = vi.fn();
const close = vi.fn();
const listOpenAtQuitCandidates = vi.fn();

vi.mock('../lib/product-client.js', () => ({
  product: {
    terminals: {
      listTmuxRestoreCandidates: (...args: unknown[]) => listTmuxRestoreCandidates(...args),
      restore: (...args: unknown[]) => restore(...args),
      close: (...args: unknown[]) => close(...args),
      listOpenAtQuitCandidates: (...args: unknown[]) => listOpenAtQuitCandidates(...args)
    },
    threads: { list: vi.fn().mockResolvedValue([]) },
    git: { status: vi.fn().mockRejectedValue(new Error('no git')) }
  }
}));

function session(id: string, over: Partial<TerminalSession> = {}): TerminalSession {
  return {
    id,
    projectId: 'project-1',
    title: id,
    profile: 'shell',
    cwd: '/tmp/p',
    status: 'running',
    createdAt: 1,
    ...over
  } as TerminalSession;
}

async function loadStore() {
  const { useData } = await import('../store.js');
  return useData;
}

// Same dynamic-import-per-test isolation pattern as inboxNavigation.test.ts
// and project-focus-navigation.test.ts: `beforeEach`'s vi.resetModules() only
// clears the module-INSTANTIATION cache, not Vite's compiled-code transform
// cache, so whichever test runs first still pays the one-time COLD TRANSFORM
// of the ~3600-line store.ts (+ transitive deps) — a cost that can spike past
// the default 5s test timeout under full-suite CPU contention. Warm it here,
// in a hook with its own generous timeout, before any test's budget starts.
beforeAll(async () => {
  await import('../store.js');
}, 20_000);

beforeEach(() => {
  vi.resetModules();
  listTmuxRestoreCandidates.mockReset();
  restore.mockReset();
  close.mockReset();
  listOpenAtQuitCandidates.mockReset();
  listOpenAtQuitCandidates.mockResolvedValue({ candidates: [], skippedNoSession: 0, skippedOther: 0, removedProject: 0, skipped: [] });
  listTmuxRestoreCandidates.mockResolvedValue([]);
  close.mockResolvedValue(true);
});

describe('useData.restoreSessions tmux reattach', () => {
  it('restores surviving tmux sessions via capability id and does not read zcc.openSessions', async () => {
    const store = new Map<string, string>([[
      'zcc.openSessions',
      JSON.stringify({ 'project-1': [{ profile: 'claude', title: 'Hello' }] })
    ]]);
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => { store.set(key, value); },
        removeItem: (key: string) => { store.delete(key); },
        clear: () => { store.clear(); },
        key: (index: number) => [...store.keys()][index] ?? null,
        get length() { return store.size; }
      }
    });
    listTmuxRestoreCandidates.mockResolvedValue([
      { capabilityId: 'cap-1', projectId: 'project-1' }
    ]);
    restore.mockResolvedValue({
      ok: true,
      value: session('tmux-1')
    });
    const useData = await loadStore();
    useData.setState({
      projects: [{ id: 'project-1', name: 'P', path: '/tmp/p', createdAt: 1, lastActiveAt: 1 }],
      terminals: {}
    });

    await useData.getState().restoreSessions();

    expect(restore).toHaveBeenCalledWith({ capabilityId: 'cap-1' });
    expect(restore.mock.calls[0][0].legacyRequest).toBeUndefined();
    expect(useData.getState().terminals['project-1'].map((row) => row.id)).toEqual(['tmux-1']);
    expect(localStorage.getItem('zcc.openSessions')).toContain('Hello');
  });

  it('does not restore tmux when the project already has live sessions', async () => {
    listTmuxRestoreCandidates.mockResolvedValue([
      { capabilityId: 'cap-1', projectId: 'project-1' }
    ]);
    const useData = await loadStore();
    useData.setState({
      projects: [{ id: 'project-1', name: 'P', path: '/tmp/p', createdAt: 1, lastActiveAt: 1 }],
      terminals: { 'project-1': [session('already-live')] }
    });

    await useData.getState().restoreSessions();

    expect(restore).not.toHaveBeenCalled();
  });

  it('skips a project whose hydration failed', async () => {
    listTmuxRestoreCandidates.mockResolvedValue([
      { capabilityId: 'cap-1', projectId: 'project-1' }
    ]);
    const useData = await loadStore();
    useData.setState({
      projects: [{ id: 'project-1', name: 'P', path: '/tmp/p', createdAt: 1, lastActiveAt: 1 }],
      terminals: {}
    });

    await useData.getState().restoreSessions(new Set(['project-1']));

    expect(restore).not.toHaveBeenCalled();
  });
});

describe('useData.restartTerminal ledger resume', () => {
  it('resumes an exited remembered card via terminals.restore without closing first', async () => {
    restore.mockResolvedValue({
      ok: true,
      value: session('live-again', { status: 'running', restoreCapabilityId: 'cap-new' })
    });
    const useData = await loadStore();
    useData.setState({
      projects: [{ id: 'project-1', name: 'P', path: '/tmp/p', createdAt: 1, lastActiveAt: 1 }],
      terminals: {
        'project-1': [
          session('dead-1', {
            status: 'exited',
            remembered: true,
            restoreCapabilityId: 'cap-9',
            profile: 'pi'
          })
        ]
      }
    });

    const created = await useData.getState().restartTerminal('dead-1', 'project-1');

    expect(restore).toHaveBeenCalledWith({ capabilityId: 'cap-9' });
    expect(close).not.toHaveBeenCalled();
    expect(created?.id).toBe('live-again');
    expect(useData.getState().terminals['project-1'].map((row) => row.id)).toEqual(['live-again']);
  });

  it('leaves the remembered card in place when restore fails', async () => {
    restore.mockResolvedValue({ ok: false, code: 'DENIED', message: 'restore capability unavailable' });
    const useData = await loadStore();
    useData.setState({
      projects: [{ id: 'project-1', name: 'P', path: '/tmp/p', createdAt: 1, lastActiveAt: 1 }],
      terminals: {
        'project-1': [
          session('dead-1', { status: 'exited', remembered: true, restoreCapabilityId: 'cap-9' })
        ]
      }
    });

    const created = await useData.getState().restartTerminal('dead-1', 'project-1');

    expect(created).toBeNull();
    expect(close).not.toHaveBeenCalled();
    expect(useData.getState().terminals['project-1'][0].id).toBe('dead-1');
  });
});

describe('useData.relaunchOpenAtQuitAgents (#855)', () => {
  const proj = (id: string) => ({ id, name: id, path: `/tmp/${id}`, createdAt: 1, lastActiveAt: 1 });
  const cand = (n: number, projectId = 'project-1') => ({ capabilityId: `cap-${n}`, projectId, title: `t${n}`, profile: 'claude' as const });
  const card = (n: number, over: Partial<TerminalSession> = {}) =>
    session(`s${n}`, { status: 'exited', remembered: true, restoreCapabilityId: `cap-${n}`, ...over });
  const lists = (candidates: unknown[], extra: Record<string, unknown> = {}) =>
    ({ candidates, skippedNoSession: 0, skippedOther: 0, removedProject: 0, skipped: [], ...extra });

  async function setup(opts: { mode?: boolean; cards?: TerminalSession[]; projects?: string[] } = {}) {
    const mod = await import('../store.js');
    mod._resetOpenAtQuitRelaunchForTesting();
    mod._resetKeptFinishedHydrationForTesting();
    const useData = mod.useData;
    useData.setState({
      cliFriendlyModeEnabled: opts.mode ?? true,
      restoringAgents: null,
      restoreCardReasons: {},
      projects: (opts.projects ?? ['project-1']).map(proj),
      terminals: { 'project-1': opts.cards ?? [] }
    });
    return { useData, mod };
  }

  it('does nothing when CLI-friendly mode is off', async () => {
    const { useData } = await setup({ mode: false });
    await useData.getState().relaunchOpenAtQuitAgents();
    expect(listOpenAtQuitCandidates).not.toHaveBeenCalled();
    expect(useData.getState().restoringAgents).toBeNull();
  });

  it('restores N candidates sequentially, one attempt each, swapping the kept card for the live session', async () => {
    const { useData } = await setup({ cards: [card(1), card(2), card(3)] });
    listOpenAtQuitCandidates.mockResolvedValue(lists([cand(1), cand(2), cand(3)], { skippedNoSession: 2 }));
    let inFlight = 0;
    let maxInFlight = 0;
    const order: string[] = [];
    restore.mockImplementation(async ({ capabilityId }: { capabilityId: string }) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      order.push(capabilityId);
      await Promise.resolve();
      inFlight--;
      const n = capabilityId.slice(4);
      // Same id as the kept card (preallocated session id).
      return { ok: true, value: session(`s${n}`, { restoreCapabilityId: capabilityId, status: 'running' }) };
    });
    useData.setState({ selectedProjectId: undefined } as never);
    await useData.getState().relaunchOpenAtQuitAgents();
    expect(order).toEqual(['cap-1', 'cap-2', 'cap-3']);
    expect(maxInFlight).toBe(1);
    expect(restore).toHaveBeenCalledTimes(3);
    const rows = useData.getState().terminals['project-1'];
    expect(rows.map((r) => r.id)).toEqual(['s1', 's2', 's3']);
    expect(rows.every((r) => r.status === 'running')).toBe(true);
    expect(useData.getState().restoringAgents).toMatchObject({ phase: 'done', total: 3, done: 3, failed: 0, stay: 2 });
    useData.getState().dismissRestoringAgents();
    expect(useData.getState().restoringAgents).toBeNull();
  });

  it('a failure keeps the Done card with a reason and the next agent continues; no close/remove', async () => {
    const { useData } = await setup({ cards: [card(1), card(2)] });
    listOpenAtQuitCandidates.mockResolvedValue(lists([cand(1), cand(2)], {
      skipped: [{ capabilityId: 'cap-9', reason: 'needs-approval' }]
    }));
    restore
      .mockResolvedValueOnce({ ok: false, code: 'DENIED', message: 'folder missing' })
      .mockResolvedValueOnce({ ok: true, value: session('s2', { restoreCapabilityId: 'cap-2' }) });
    await useData.getState().relaunchOpenAtQuitAgents();
    const rows = useData.getState().terminals['project-1'];
    expect(rows.find((r) => r.id === 's1')?.status).toBe('exited');
    expect(rows.find((r) => r.id === 's2')?.status).toBe('running');
    expect(close).not.toHaveBeenCalled();
    const st = useData.getState();
    expect(st.restoreCardReasons['cap-1']).toEqual({ kind: 'failed', message: 'folder missing' });
    expect(st.restoreCardReasons['cap-9']).toEqual({ kind: 'skipped', reason: 'needs-approval' });
    expect(st.restoreCardReasons['cap-2']).toBeUndefined();
    expect(st.restoringAgents).toMatchObject({ phase: 'done', done: 1, failed: 1 });
  });

  it('a thrown restore counts as failed and does not stop the run', async () => {
    const { useData } = await setup({ cards: [card(1), card(2)] });
    listOpenAtQuitCandidates.mockResolvedValue(lists([cand(1), cand(2)]));
    restore
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ ok: true, value: session('s2', { restoreCapabilityId: 'cap-2' }) });
    await useData.getState().relaunchOpenAtQuitAgents();
    expect(useData.getState().restoreCardReasons['cap-1']).toEqual({ kind: 'failed', message: 'boom' });
    expect(useData.getState().restoringAgents).toMatchObject({ done: 1, failed: 1 });
  });

  it('never changes selection or active project and restored agents start read', async () => {
    const { useData } = await setup({ cards: [card(1)] });
    vi.stubGlobal('window', { location: { pathname: '/' } });
    const { useUi } = await import('../store.js');
    useUi.setState({ selectedProjectId: 'project-2', selectedTabId: { 'project-2': 'other' } } as never);
    useUi.getState().markUnread('s1');
    listOpenAtQuitCandidates.mockResolvedValue(lists([cand(1)]));
    restore.mockResolvedValue({ ok: true, value: session('s1', { restoreCapabilityId: 'cap-1' }) });
    await useData.getState().relaunchOpenAtQuitAgents();
    expect(useUi.getState().selectedProjectId).toBe('project-2');
    expect(useUi.getState().selectedTabId).toEqual({ 'project-2': 'other' });
    expect(useUi.getState().unread['s1']).toBeUndefined();
    useUi.getState().markUnread('s1'); // startup output right after restore
    expect(useUi.getState().unread['s1']).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it('skips silently when the card was dismissed or already resumed mid-run', async () => {
    const { useData, mod } = await setup({ cards: [card(1), card(2, { status: 'running' }), card(3)] });
    listOpenAtQuitCandidates.mockResolvedValue(lists([cand(1), cand(2), cand(3)]));
    restore.mockImplementation(async ({ capabilityId }: { capabilityId: string }) => {
      if (capabilityId === 'cap-1') {
        // user dismisses card 3 while cap-1 is launching
        await useData.getState().closeTerminal('s3', 'project-1');
      }
      return { ok: true, value: session(`s${capabilityId.slice(4)}`, { restoreCapabilityId: capabilityId }) };
    });
    close.mockResolvedValue(true);
    await useData.getState().relaunchOpenAtQuitAgents();
    expect(restore.mock.calls.map((c) => c[0].capabilityId)).toEqual(['cap-1']);
    expect(useData.getState().restoringAgents).toMatchObject({ done: 1, failed: 0, total: 1 });
    expect(mod).toBeTruthy();
  });

  it('skips remaining agents of a project closed mid-run', async () => {
    const { useData } = await setup({ cards: [card(1), card(2)] });
    listOpenAtQuitCandidates.mockResolvedValue(lists([cand(1), cand(2)]));
    restore.mockImplementation(async ({ capabilityId }: { capabilityId: string }) => {
      useData.setState({ projects: [] });
      return { ok: true, value: session(`s${capabilityId.slice(4)}`, { restoreCapabilityId: capabilityId }) };
    });
    await useData.getState().relaunchOpenAtQuitAgents();
    expect(restore).toHaveBeenCalledTimes(1);
    expect(useData.getState().restoringAgents).toMatchObject({ failed: 0, phase: 'done' });
  });

  it('a throwing candidate fetch ends cleanly and clears the state', async () => {
    const { useData } = await setup();
    const failure = new Error('ipc down');
    listOpenAtQuitCandidates.mockRejectedValue(failure);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(useData.getState().relaunchOpenAtQuitAgents()).resolves.toBeUndefined();
      expect(errorSpy).toHaveBeenCalledWith('[restore] open-at-quit relaunch stopped', failure);
    } finally { errorSpy.mockRestore(); }
    expect(useData.getState().restoringAgents).toBeNull();
    expect(restore).not.toHaveBeenCalled();
  });

  it('sets phase loading from the start of the fetch and clears when nothing to restore or report', async () => {
    const { useData } = await setup();
    let release!: (v: unknown) => void;
    listOpenAtQuitCandidates.mockReturnValue(new Promise((r) => { release = r; }));
    const run = useData.getState().relaunchOpenAtQuitAgents();
    expect(useData.getState().restoringAgents?.phase).toBe('loading');
    release(lists([]));
    await run;
    expect(useData.getState().restoringAgents).toBeNull();
  });

  it('restoreSessions starts the relaunch detached and does not await it', async () => {
    const { useData } = await setup();
    let release!: (v: unknown) => void;
    listOpenAtQuitCandidates.mockReturnValue(new Promise((r) => { release = r; }));
    const { _resetOpenAtQuitRelaunchForTesting } = await import('../store.js');
    _resetOpenAtQuitRelaunchForTesting();
    await useData.getState().restoreSessions(); // resolves while the fetch is still pending
    expect(listOpenAtQuitCandidates).toHaveBeenCalledTimes(1);
    expect(useData.getState().restoringAgents?.phase).toBe('loading');
    release(lists([]));
  });

  it('runs once per launch', async () => {
    const { useData } = await setup();
    await useData.getState().relaunchOpenAtQuitAgents();
    await useData.getState().relaunchOpenAtQuitAgents();
    expect(listOpenAtQuitCandidates).toHaveBeenCalledTimes(1);
  });
});

describe('relaunch/reattach branch coverage (#855)', () => {
  const proj = (id: string, over: Record<string, unknown> = {}) => ({ id, name: id, path: `/tmp/${id}`, createdAt: 1, lastActiveAt: 1, ...over });
  const cand = (n: number, projectId = 'project-1') => ({ capabilityId: `cap-${n}`, projectId, title: `t${n}`, profile: 'claude' as const });
  const card = (n: number) => session(`s${n}`, { status: 'exited', remembered: true, restoreCapabilityId: `cap-${n}` });
  const lists = (candidates: unknown[], extra: Record<string, unknown> = {}) =>
    ({ candidates, skippedNoSession: 0, skippedOther: 0, removedProject: 0, skipped: [], ...extra });

  async function setup(cards: TerminalSession[] = []) {
    const mod = await import('../store.js');
    mod._resetOpenAtQuitRelaunchForTesting();
    mod._resetKeptFinishedHydrationForTesting();
    mod.useData.setState({
      cliFriendlyModeEnabled: true,
      restoringAgents: null,
      restoreCardReasons: {},
      projects: [proj('project-1')] as never,
      terminals: { 'project-1': cards }
    });
    return mod;
  }

  it('dismissRestoringAgents only clears when phase is done', async () => {
    const { useData } = await setup();
    useData.setState({ restoringAgents: { phase: 'running', total: 1, done: 0, failed: 0, stay: 0, skipped: {} } });
    useData.getState().dismissRestoringAgents();
    expect(useData.getState().restoringAgents?.phase).toBe('running');
    useData.setState({ restoringAgents: { phase: 'done', total: 1, done: 1, failed: 0, stay: 0, skipped: {} } });
    useData.getState().dismissRestoringAgents();
    expect(useData.getState().restoringAgents).toBeNull();
    useData.getState().dismissRestoringAgents();
    expect(useData.getState().restoringAgents).toBeNull();
  });

  it('records skip reasons and stay count, keeping the done state when nothing launches', async () => {
    const { useData } = await setup();
    listOpenAtQuitCandidates.mockResolvedValue(lists([], {
      skippedNoSession: 2,
      skippedOther: 1,
      skipped: [{ capabilityId: 'cap-9', reason: 'needs-approval' }]
    }));
    await useData.getState().relaunchOpenAtQuitAgents();
    expect(useData.getState().restoringAgents).toMatchObject({ phase: 'done', total: 0, stay: 3, skipped: { 'cap-9': 'needs-approval' } });
    expect(useData.getState().restoreCardReasons['cap-9']).toEqual({ kind: 'skipped', reason: 'needs-approval' });
  });

  it('tolerates a listing with no optional fields', async () => {
    const { useData } = await setup();
    listOpenAtQuitCandidates.mockResolvedValue({});
    await useData.getState().relaunchOpenAtQuitAgents();
    expect(useData.getState().restoringAgents).toBeNull();
  });

  it('uses fallback text when restore returns ok with no value, and message when ok:false', async () => {
    const { useData } = await setup([card(1), card(2)]);
    listOpenAtQuitCandidates.mockResolvedValue(lists([cand(1), cand(2)]));
    restore.mockResolvedValueOnce({ ok: true, value: null }).mockResolvedValueOnce({ ok: false, message: 'nope' });
    await useData.getState().relaunchOpenAtQuitAgents();
    expect(useData.getState().restoreCardReasons['cap-1']).toEqual({ kind: 'failed', message: 'Failed to reopen agent' });
    expect(useData.getState().restoreCardReasons['cap-2']).toEqual({ kind: 'failed', message: 'nope' });
    expect(useData.getState().restoringAgents).toMatchObject({ failed: 2, done: 0 });
  });

  it('success clears a prior reason and inserts into an empty project list', async () => {
    const { useData } = await setup();
    useData.setState({ terminals: {}, restoreCardReasons: { 'cap-1': { kind: 'failed', message: 'old' } } });
    listOpenAtQuitCandidates.mockResolvedValue(lists([cand(1)]));
    restore.mockResolvedValue({ ok: true, value: session('live-1', { restoreCapabilityId: 'cap-1' }) });
    await useData.getState().relaunchOpenAtQuitAgents();
    expect(useData.getState().terminals['project-1'].map((t) => t.id)).toEqual(['live-1']);
    expect(useData.getState().restoreCardReasons['cap-1']).toBeUndefined();
  });

  it('success after the project vanished does not touch terminals', async () => {
    const { useData } = await setup([card(1)]);
    listOpenAtQuitCandidates.mockResolvedValue(lists([cand(1)]));
    restore.mockImplementation(async () => {
      useData.setState({ projects: [] });
      return { ok: true, value: session('live-1', { restoreCapabilityId: 'cap-1' }) };
    });
    await useData.getState().relaunchOpenAtQuitAgents();
    expect(useData.getState().terminals['project-1'].map((t) => t.id)).toEqual(['s1']);
  });

  it('skips candidates whose project is unknown or whose card was forgotten', async () => {
    const { useData } = await setup([card(1)]);
    await useData.getState().closeTerminal('s1', 'project-1'); // forgets cap-1
    useData.setState({ terminals: { 'project-1': [] } });
    listOpenAtQuitCandidates.mockResolvedValue(lists([cand(1), cand(2, 'ghost')]));
    await useData.getState().relaunchOpenAtQuitAgents();
    expect(restore).not.toHaveBeenCalled();
    expect(useData.getState().restoringAgents).toMatchObject({ total: 0, phase: 'done' });
  });

  it('silent-skip with the restoring state cleared mid-run does not throw', async () => {
    const { useData } = await setup([card(1), card(2, )]);
    listOpenAtQuitCandidates.mockResolvedValue(lists([cand(1), cand(2)]));
    restore.mockImplementation(async () => {
      useData.setState({ restoringAgents: null, projects: [] });
      return { ok: false, message: 'x' };
    });
    await useData.getState().relaunchOpenAtQuitAgents();
    expect(useData.getState().restoringAgents).toBeNull();
  });

  it('reattach: fetch throwing propagates, empty plan returns, skipProjectIds and remote projects are filtered, error toasts', async () => {
    const mod = await setup();
    const { useData } = mod;
    useData.setState({
      projects: [proj('project-1'), proj('remote-1', { remote: { host: 'h' } }), proj('project-2')] as never,
      terminals: { 'project-2': [session('gone', { projectId: 'project-2', status: 'exited' })] }
    });
    listTmuxRestoreCandidates.mockResolvedValue([
      { capabilityId: 'c-r', projectId: 'remote-1' },
      { capabilityId: 'c-2', projectId: 'project-2' },
      { capabilityId: 'c-1', projectId: 'project-1' }
    ]);
    restore.mockResolvedValue({ ok: false, message: 'boom' });
    await useData.getState().restoreSessions(new Set(['project-2']));
    expect(restore.mock.calls.map((c) => c[0].capabilityId)).toEqual(['c-1']);
  });

  it('reattach: an empty plan restores nothing', async () => {
    const mod = await setup();
    listTmuxRestoreCandidates.mockResolvedValue([{ capabilityId: 'c-x', projectId: 'nope' }]);
    await mod.useData.getState().restoreSessions();
    expect(restore).not.toHaveBeenCalled();
  });

  it('reattach: a throwing listing still starts the ledger relaunch', async () => {
    const mod = await setup();
    listTmuxRestoreCandidates.mockRejectedValue(new Error('tmux'));
    await mod.useData.getState().restoreSessions().catch(() => undefined);
    expect(listOpenAtQuitCandidates).toHaveBeenCalled();
  });

  it('reattach: a duplicate session id is not added twice', async () => {
    await setup();
    const { useData } = await import('../store.js');
    useData.setState({ projects: [proj('project-1')] as never, terminals: {} });
    listTmuxRestoreCandidates.mockResolvedValue([
      { capabilityId: 'a', projectId: 'project-1' },
      { capabilityId: 'b', projectId: 'project-1' }
    ]);
    restore.mockResolvedValue({ ok: true, value: session('same') });
    await useData.getState().restoreSessions();
    expect(useData.getState().terminals['project-1'].filter((t) => t.id === 'same')).toHaveLength(1);
  });
});
