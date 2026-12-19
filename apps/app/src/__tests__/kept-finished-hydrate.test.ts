// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KEPT_FINISHED_CLI_CAP, type TerminalSession } from '@zana-ai/zcc-domain/product';

const h = vi.hoisted(() => ({
  list: null as unknown as ReturnType<typeof vi.fn>,
  close: null as unknown as ReturnType<typeof vi.fn>
}));
vi.mock('../lib/app-surface.js', () => ({ hasDesktopBridge: () => true }));
vi.mock('../lib/product-client.js', () => ({ product: new Proxy({}, { get: (_t, group) => new Proxy({}, {
  get: (_t2, method) => {
    if (group === 'terminals' && method === 'listKeptFinishedSessions') return (...a: unknown[]) => h.list(...a);
    if (group === 'terminals' && method === 'close') return (...a: unknown[]) => h.close(...a);
    if (method === 'groups') return { list: async () => [], onChanged: () => () => {} };
    if (String(method).startsWith('on')) return () => () => {};
    return async () => [];
  }
}) }) }));
import { useData, _resetKeptFinishedHydrationForTesting } from '../store.js';

const PID = 'p1';
function done(id: string, over: Partial<TerminalSession> = {}): TerminalSession {
  return {
    id, projectId: PID, title: id, profile: 'claude', cwd: '/tmp', status: 'exited', createdAt: 1,
    finishedAt: 10, remembered: true, restoreCapabilityId: `cap-${id}`, ...over
  } as TerminalSession;
}
const ids = () => (useData.getState().terminals[PID] ?? []).map((t) => t.id);

beforeEach(() => {
  _resetKeptFinishedHydrationForTesting();
  h.list = vi.fn().mockResolvedValue([]);
  h.close = vi.fn().mockResolvedValue(true);
  useData.setState({ projects: [{ id: PID, name: 'P', path: '/tmp', createdAt: 1, lastActiveAt: 1 }], terminals: {}, cliFinishedRetention: undefined });
});

describe('hydrateKeptFinished', () => {
  it('adds kept cards as exited remembered sessions, once per launch', async () => {
    h.list.mockResolvedValue([done('a'), done('b')]);
    await useData.getState().hydrateKeptFinished();
    await useData.getState().hydrateKeptFinished();
    expect(h.list).toHaveBeenCalledTimes(1);
    expect(ids()).toEqual(['a', 'b']);
    expect(useData.getState().terminals[PID]?.[0]).toMatchObject({ status: 'exited', remembered: true });
  });

  it('skips ids already present and leaves live sessions untouched', async () => {
    useData.setState({ terminals: { [PID]: [{ ...done('a'), status: 'running', remembered: undefined } as TerminalSession] } });
    h.list.mockResolvedValue([done('a'), done('b')]);
    await useData.getState().hydrateKeptFinished();
    expect(ids()).toEqual(['a', 'b']);
    expect(useData.getState().terminals[PID]?.[0].status).toBe('running');
  });

  it('stays quiet when main fails or returns nothing', async () => {
    h.list.mockRejectedValue(new Error('boom'));
    await expect(useData.getState().hydrateKeptFinished()).resolves.toBeUndefined();
    expect(ids()).toEqual([]);
    _resetKeptFinishedHydrationForTesting();
    h.list.mockResolvedValue([]);
    await useData.getState().hydrateKeptFinished();
    expect(ids()).toEqual([]);
  });

  it('does not bring back a card dismissed before hydration finished', async () => {
    useData.setState({ terminals: { [PID]: [done('a')] } });
    await useData.getState().closeTerminal('a', PID);
    expect(h.close).toHaveBeenCalledWith('a', undefined);
    h.list.mockResolvedValue([done('a'), done('b')]);
    await useData.getState().hydrateKeptFinished();
    expect(ids()).toEqual(['b']);
  });

  it('applies the per-Project cap to hydrated cards', async () => {
    const many = Array.from({ length: KEPT_FINISHED_CLI_CAP + 3 }, (_v, i) => done(`s${i}`, { finishedAt: i }));
    h.list.mockResolvedValue(many);
    await useData.getState().hydrateKeptFinished();
    expect(ids()).toHaveLength(KEPT_FINISHED_CLI_CAP);
    expect(ids()).not.toContain('s0');
  });
});

describe('markExited under CLI-friendly mode', () => {
  const live = (id: string, over: Partial<TerminalSession> = {}) =>
    ({ ...done(id), status: 'running', remembered: undefined, finishedAt: undefined, ...over }) as TerminalSession;

  it('marks a kept CLI agent remembered so it outlives the setting being turned off', () => {
    useData.setState({ cliFriendlyModeEnabled: true, terminals: { [PID]: [live('a'), live('sh', { profile: 'shell' }), live('w', { cohort: { executionId: 'e', role: 'worker' } as never })] } });
    for (const id of ['a', 'sh', 'w']) useData.getState().markExited(id);
    const by = (id: string) => useData.getState().terminals[PID]?.find((t) => t.id === id);
    expect(by('a')?.remembered).toBe(true);
    expect(by('sh')?.remembered).toBeUndefined();
    expect(by('w')?.remembered).toBeUndefined();
  });

  it('does not mark anything remembered when the setting is off', () => {
    useData.setState({ cliFriendlyModeEnabled: false, terminals: { [PID]: [live('a')] } });
    useData.getState().markExited('a');
    expect(useData.getState().terminals[PID]?.[0].remembered).toBeUndefined();
  });

  it('applies a configured count per Project, newest kept', async () => {
    useData.setState({ cliFinishedRetention: { maxCount: 2 } });
    h.list.mockResolvedValue([done('a', { finishedAt: 1 }), done('b', { finishedAt: 3 }), done('c', { finishedAt: 2 })]);
    await useData.getState().hydrateKeptFinished();
    expect(ids().sort()).toEqual(['b', 'c']);
  });

  it('drops cards older than the configured age, keeps boundary and newer', async () => {
    const now = Date.now();
    const day = 86_400_000;
    useData.setState({ cliFinishedRetention: { maxCount: 50, maxAgeDays: 7 } });
    h.list.mockResolvedValue([
      done('old', { finishedAt: now - 8 * day }),
      done('edge', { finishedAt: now - 7 * day + 60_000 }),
      done('new', { finishedAt: now - 1000 })
    ]);
    await useData.getState().hydrateKeptFinished();
    expect(ids().sort()).toEqual(['edge', 'new']);
  });

  it('combines count and age; keep none drops everything', async () => {
    const now = Date.now();
    useData.setState({ cliFinishedRetention: { maxCount: 1, maxAgeDays: 7 } });
    h.list.mockResolvedValue([done('a', { finishedAt: now - 1000 }), done('b', { finishedAt: now - 2000 })]);
    await useData.getState().hydrateKeptFinished();
    expect(ids()).toEqual(['a']);
    useData.getState().setCliFinishedRetention({ maxCount: 0 });
    expect(ids()).toEqual([]);
  });

  it('absent policy keeps the legacy cap and ignores age', async () => {
    h.list.mockResolvedValue([done('ancient', { finishedAt: 1 })]);
    await useData.getState().hydrateKeptFinished();
    expect(ids()).toEqual(['ancient']);
  });

  it('a policy change trims immediately and does not re-add trimmed cards on hydration', async () => {
    useData.setState({ terminals: { [PID]: [done('a', { finishedAt: 1 }), done('b', { finishedAt: 2 })] } });
    useData.getState().setCliFinishedRetention({ maxCount: 1 });
    expect(ids()).toEqual(['b']);
    h.list.mockResolvedValue([done('a', { finishedAt: 1 }), done('b', { finishedAt: 2 })]);
    await useData.getState().hydrateKeptFinished();
    expect(ids()).toEqual(['b']);
  });

  it('leaves running sessions and non-keepable cards alone', () => {
    useData.setState({ terminals: { [PID]: [{ ...done('live'), status: 'running' } as TerminalSession, done('a', { finishedAt: 1 })] } });
    useData.getState().setCliFinishedRetention({ maxCount: 0 });
    expect(ids()).toEqual(['live']);
  });
});
