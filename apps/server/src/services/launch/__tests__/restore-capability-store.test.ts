import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRestoreCapabilityStore, OPEN_AT_QUIT_TTL_MS, type RestoreCapability } from '../restore-capability-store.js';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('restore capability store', () => {
  it('reserves without consuming, blocks concurrent replay, and consumes after success', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'zcc-restore-cap-'));
    dirs.push(dir);
    const filePath = join(dir, 'restore.json');
    const first = createRestoreCapabilityStore({ filePath });
    first.put({
      id: 'cap-1',
      request: { projectId: 'p1', profile: 'claude', cols: 80, rows: 24, cwd: '/trusted' },
      sessionId: 'session-1',
      sessionProfile: 'claude',
      sessionTitle: 'Trusted session',
      remoteTmuxId: 'tmux-1',
      followUpExecutionId: 'execution-1',
      createdAt: 1
    });

    const reopened = createRestoreCapabilityStore({ filePath });
    expect(reopened.get('cap-1')?.request.cwd).toBe('/trusted');
    expect(reopened.list()).toMatchObject([{ id: 'cap-1', sessionId: 'session-1', followUpExecutionId: 'execution-1' }]);
    const listed = reopened.list();
    listed[0].request.cwd = '/mutated';
    expect(reopened.get('cap-1')?.request.cwd).toBe('/trusted');
    reopened.markExited('session-1', 2);
    expect(reopened.findSession('session-1')).toMatchObject({ id: 'cap-1', sessionId: 'session-1' });
    expect(reopened.findExitedSession({
      projectId: 'p1',
      profile: 'claude',
      sessionId: 'session-1'
    })).toMatchObject({
      sessionTitle: 'Trusted session',
      remoteTmuxId: 'tmux-1',
      exitedAt: 2
    });
    expect(reopened.findExitedSession({
      projectId: 'other',
      profile: 'claude',
      sessionId: 'session-1'
    })).toBeUndefined();
    expect(reopened.findExitedSession({
      projectId: 'p1',
      profile: 'shell',
      sessionId: 'session-1'
    })).toBeUndefined();
    reopened.put({
      ...reopened.get('cap-1')!,
      request: { projectId: 'p1', profile: 'shell', cols: 80, rows: 24 }
    });
    expect(reopened.findExitedSession({
      projectId: 'p1',
      profile: 'claude',
      sessionId: 'session-1'
    })?.remoteTmuxId).toBe('tmux-1');
    const reserved = reopened.reserve('cap-1');
    expect(reserved?.capability.request.cwd).toBeUndefined();
    expect(reopened.reserve('cap-1')).toBeUndefined();
    expect(reopened.consume('cap-1', reserved!.reservationId)).toBe(true);
    expect(reopened.get('cap-1')).toBeUndefined();
  });

  it('does not resolve unknown, live, or targetless sessions as legacy reconnect targets', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'zcc-restore-cap-'));
    dirs.push(dir);
    const store = createRestoreCapabilityStore({ filePath: join(dir, 'restore.json') });
    store.put({
      id: 'live-cap',
      request: { projectId: 'p1', profile: 'claude', cols: 80, rows: 24 },
      sessionId: 'live-session',
      sessionProfile: 'claude',
      sessionTitle: 'Live session',
      remoteTmuxId: 'live-tmux',
      createdAt: 1
    });
    store.put({
      id: 'local-cap',
      request: { projectId: 'p1', profile: 'claude', cols: 80, rows: 24 },
      sessionId: 'local-session',
      sessionProfile: 'claude',
      sessionTitle: 'Local session',
      createdAt: 1
    });
    store.markExited('local-session', 2);

    expect(store.findExitedSession({ projectId: 'p1', profile: 'claude', sessionId: 'missing' })).toBeUndefined();
    expect(store.findExitedSession({ projectId: 'p1', profile: 'claude', sessionId: 'live-session' })).toBeUndefined();
    expect(store.findExitedSession({ projectId: 'p1', profile: 'claude', sessionId: 'local-session' })).toBeUndefined();
  });

  it('releases a failed launch reservation for retry', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'zcc-restore-cap-'));
    dirs.push(dir);
    const store = createRestoreCapabilityStore({ filePath: join(dir, 'restore.json') });
    store.put({
      id: 'cap-1',
      request: { projectId: 'p1', profile: 'claude', cols: 80, rows: 24 },
      createdAt: 1
    });

    const first = store.reserve('cap-1')!;
    store.put({
      id: 'cap-1',
      request: { projectId: 'p1', profile: 'shell', cols: 10, rows: 10 },
      createdAt: 2
    });
    expect(store.get('cap-1')?.request.profile).toBe('claude');
    expect(store.release('cap-1', 'wrong-reservation')).toBe(false);
    expect(store.reserve('cap-1')).toBeUndefined();
    expect(store.release('cap-1', first.reservationId)).toBe(true);
    expect(store.reserve('cap-1')).toBeDefined();
  });

  it('removes stale capabilities by session during bounded orphan cleanup', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'zcc-restore-cap-'));
    dirs.push(dir);
    const store = createRestoreCapabilityStore({ filePath: join(dir, 'restore.json') });
    store.put({
      id: 'stale-cap',
      request: { projectId: 'p1', profile: 'claude', cols: 80, rows: 24 },
      sessionId: 'stale-session',
      createdAt: 1
    });

    expect(store.removeSession('stale-session')).toBe(true);
    expect(store.findSession('stale-session')).toBeUndefined();
    expect(store.removeSession('stale-session')).toBe(false);
  });

  describe('retention cap', () => {
    const cap = (id: string, extra: Record<string, unknown> = {}, createdAt = 1) => ({
      id,
      request: { projectId: 'p1', profile: 'claude' as const, cols: 80, rows: 24 },
      createdAt,
      ...extra
    });
    async function fresh(maxEntries: number) {
      const dir = await mkdtemp(join(tmpdir(), 'zcc-restore-cap-'));
      dirs.push(dir);
      return createRestoreCapabilityStore({ filePath: join(dir, 'restore.json'), maxEntries });
    }

    it('keeps a live follow-up entry across >200 newer puts (default cap)', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'zcc-restore-cap-'));
      dirs.push(dir);
      const filePath = join(dir, 'restore.json');
      const store = createRestoreCapabilityStore({ filePath });
      store.put(cap('live', { sessionId: 's-live', followUpExecutionId: 'exec-1' }));
      for (let i = 0; i < 250; i += 1) store.put(cap(`n${i}`, {}, i + 2));
      const reopened = createRestoreCapabilityStore({ filePath });
      expect(reopened.get('live')).toMatchObject({ followUpExecutionId: 'exec-1' });
      expect(reopened.list().length).toBe(200);
    });

    it('evicts exited entries before unprotected ones, oldest first, keeping order', async () => {
      const store = await fresh(3);
      store.put(cap('plain-old'));
      store.put(cap('exited', { sessionId: 's1', exitedAt: 5 }));
      store.put(cap('live', { sessionId: 's2' }));
      store.put(cap('new'));
      expect(store.list().map((e) => e.id)).toEqual(['plain-old', 'live', 'new']);
      store.put(cap('newer'));
      expect(store.list().map((e) => e.id)).toEqual(['live', 'new', 'newer']);
    });

    it('protects kept exited entries from soft-cap eviction, but not plain exited ones', async () => {
      const store = await fresh(3);
      store.put(cap('kept', { sessionId: 'sk' }));
      store.markExited('sk', 5, { kept: true });
      store.put(cap('plain-exited', { sessionId: 'sp' }));
      store.markExited('sp', 6);
      store.put(cap('a'));
      store.put(cap('b'));
      expect(store.get('kept')).toMatchObject({ kept: true, exitedAt: 5 });
      expect(store.get('plain-exited')).toBeUndefined();
      expect(store.list().map((e) => e.id)).toEqual(['kept', 'a', 'b']);
    });

    it('exceeds the cap for protected entries, then drops oldest protected past the hard bound', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const store = await fresh(2);
      for (let i = 0; i < 4; i += 1) store.put(cap(`f${i}`, { followUpExecutionId: `e${i}` }));
      expect(store.list().map((e) => e.id)).toEqual(['f0', 'f1', 'f2', 'f3']);
      expect(warn).toHaveBeenCalled();
      store.put(cap('f4', { followUpExecutionId: 'e4' }));
      expect(store.list().map((e) => e.id)).toEqual(['f1', 'f2', 'f3', 'f4']);
      warn.mockRestore();
    });
  });
});

describe('open-at-quit marker (#855)', () => {
  const cap = (id: string, extra: Partial<RestoreCapability> = {}): RestoreCapability => ({
    id,
    request: { projectId: 'p1', profile: 'claude', cols: 80, rows: 24 },
    sessionId: `s-${id}`,
    createdAt: 1,
    ...extra
  });
  async function open(maxEntries?: number) {
    const dir = await mkdtemp(join(tmpdir(), 'zcc-restore-oaq-'));
    dirs.push(dir);
    const filePath = join(dir, 'restore.json');
    return { filePath, store: createRestoreCapabilityStore({ filePath, maxEntries }) };
  }

  it('round-trips marker, kept flag and exit time in one write', async () => {
    const { filePath, store } = await open();
    store.put(cap('a'));
    store.markExited('s-a', 50, { kept: true, openAtQuit: 40 });
    const reopened = createRestoreCapabilityStore({ filePath });
    expect(reopened.get('a')).toMatchObject({ kept: true, exitedAt: 50, openAtQuit: 40 });
    expect(reopened.listOpenAtQuit(41).map((e) => e.id)).toEqual(['a']);
  });

  it('reads an old file without the field', async () => {
    const { filePath, store } = await open();
    await writeFile(filePath, JSON.stringify({ version: 1, entries: [cap('old', { kept: true, exitedAt: 5 })] }));
    expect(store.get('old')?.openAtQuit).toBeUndefined();
    expect(store.listOpenAtQuit(10)).toEqual([]);
    expect(store.clearOpenAtQuit('old')).toBe(false);
    expect(store.clearOpenAtQuit('missing')).toBe(false);
  });

  it('clearOpenAtQuit removes the marker and the pending flag', async () => {
    const { store } = await open();
    store.put(cap('a'));
    store.markExited('s-a', 2, { kept: true, openAtQuit: 2 });
    expect(store.pendingOpenAtQuit.has('a')).toBe(true);
    expect(store.clearOpenAtQuit('a')).toBe(true);
    expect(store.pendingOpenAtQuit.has('a')).toBe(false);
    expect(store.get('a')).toMatchObject({ kept: true });
    expect(store.get('a')?.openAtQuit).toBeUndefined();
  });

  it('writes the marker with the kept flag in a single persisted write', async () => {
    const { filePath, store } = await open();
    store.put(cap('a'));
    store.markExited('s-a', 2, { kept: true, openAtQuit: 2 });
    const onDisk = JSON.parse(await readFile(filePath, 'utf8')) as { entries: RestoreCapability[] };
    expect(onDisk.entries[0]).toMatchObject({ kept: true, openAtQuit: 2, exitedAt: 2 });
  });

  it('survives the exit-handler put that spreads the existing entry (refreshRestoreCapability ordering)', async () => {
    const { store } = await open();
    store.put(cap('a'));
    store.markExited('s-a', 2, { kept: true, openAtQuit: 2 });
    const existing = store.get('a')!;
    store.put({ ...existing, request: { ...existing.request, prompt: undefined }, sessionId: 's-a', exitedAt: 9 });
    store.markExited('s-a', 10, { kept: true });
    expect(store.get('a')).toMatchObject({ kept: true, openAtQuit: 2, exitedAt: 10 });
    expect(store.pendingOpenAtQuit.has('a')).toBe(true);
  });

  it('a new quit clears all earlier markers', async () => {
    const { store } = await open();
    store.put(cap('a'));
    store.put(cap('b'));
    store.put(cap('c'));
    store.markExited('s-a', 2, { kept: true, openAtQuit: 2 });
    store.markExited('s-b', 2, { kept: true, openAtQuit: 2 });
    expect(store.clearAllOpenAtQuit()).toBe(2);
    expect(store.clearAllOpenAtQuit()).toBe(0);
    store.markExited('s-c', 3, { kept: true, openAtQuit: 3 });
    expect(store.listOpenAtQuit(4).map((e) => e.id)).toEqual(['c']);
    expect(store.pendingOpenAtQuit.has('a')).toBe(false);
  });

  it('ignores and clears expired markers in one persisted write', async () => {
    const { filePath, store } = await open();
    store.put(cap('old'));
    store.put(cap('fresh'));
    store.markExited('s-old', 2, { kept: true, openAtQuit: 1000 });
    store.markExited('s-fresh', 2, { kept: true, openAtQuit: 1000 + OPEN_AT_QUIT_TTL_MS });
    const now = 1000 + OPEN_AT_QUIT_TTL_MS + 1;
    expect(store.listOpenAtQuit(now).map((e) => e.id)).toEqual(['fresh']);
    const onDisk = JSON.parse(await readFile(filePath, 'utf8')) as { entries: RestoreCapability[] };
    expect(onDisk.entries.find((e) => e.id === 'old')?.openAtQuit).toBeUndefined();
    expect(onDisk.entries.find((e) => e.id === 'old')?.kept).toBe(true);
    expect(store.pendingOpenAtQuit.has('old')).toBe(false);
  });

  it('pending entries resist soft-cap eviction; expired unpended markers do not; hard cap still applies', async () => {
    const { filePath, store } = await open(2);
    store.put(cap('a', { exitedAt: 1 }));
    store.put(cap('b', { exitedAt: 2 }));
    store.markExited('s-a', 1, { openAtQuit: 5 });
    store.put(cap('c', { exitedAt: 3 }));
    expect(store.list().map((e) => e.id)).toEqual(['a', 'c']);
    // a new process: marker persisted, not pending and long expired (epoch 5) => normal eviction
    const next = createRestoreCapabilityStore({ filePath, maxEntries: 2 });
    next.put(cap('d', { exitedAt: 4 }));
    expect(next.list().map((e) => e.id)).toEqual(['c', 'd']);
    // hard cap (2 * max) bounds even pending entries
    for (let i = 0; i < 5; i++) {
      next.put(cap(`p${i}`, { exitedAt: 10 + i }));
      next.markExited(`s-p${i}`, 10 + i, { openAtQuit: 20 + i });
    }
    // the unmarked newcomer is evicted first, so only the marked ones remain, bounded by the hard cap
    expect(next.list().length).toBeLessThanOrEqual(4);
    expect(next.list().every((e) => e.openAtQuit != null)).toBe(true);
  });

  describe('a persisted marker from the last quit protects its entry in a fresh process', () => {
    async function marked(maxEntries: number, openAtQuit: number) {
      const { filePath, store } = await open(maxEntries);
      store.put(cap('m', { exitedAt: 1, kept: true }));
      store.markExited('s-m', 1, { kept: true, openAtQuit });
      // Fresh process: nothing was added to the per-process pending set.
      const next = createRestoreCapabilityStore({ filePath, maxEntries });
      expect(next.pendingOpenAtQuit.has('m')).toBe(false);
      return next;
    }

    it('survives eviction over the cap and reports holdsOpenAtQuit until TTL expiry', async () => {
      const markedAt = Date.now();
      const next = await marked(2, markedAt);
      expect(next.holdsOpenAtQuit('m')).toBe(true);
      for (let i = 0; i < 5; i++) next.put(cap(`n${i}`, { exitedAt: 10 + i }));
      expect(next.get('m')).toMatchObject({ openAtQuit: markedAt, kept: true });
      expect(next.holdsOpenAtQuit('m', markedAt + OPEN_AT_QUIT_TTL_MS)).toBe(true);
      expect(next.holdsOpenAtQuit('m', markedAt + OPEN_AT_QUIT_TTL_MS + 1)).toBe(false);
    });

    it('is released by clearOpenAtQuit', async () => {
      const next = await marked(2, Date.now());
      expect(next.clearOpenAtQuit('m')).toBe(true);
      expect(next.holdsOpenAtQuit('m')).toBe(false);
    });

    it('an expired marker follows normal trimming', async () => {
      const next = await marked(2, Date.now() - OPEN_AT_QUIT_TTL_MS - 1000);
      expect(next.holdsOpenAtQuit('m')).toBe(false);
      next.put(cap('x', { exitedAt: 10 }));
      next.put(cap('y', { exitedAt: 11 }));
      next.put(cap('z', { exitedAt: 12 }));
      expect(next.list().length).toBeLessThanOrEqual(2);
    });

    it('holdsOpenAtQuit is true for a pending id and false for unknown or unmarked ids', async () => {
      const { store } = await open();
      store.put(cap('plain'));
      expect(store.holdsOpenAtQuit('plain')).toBe(false);
      expect(store.holdsOpenAtQuit('missing')).toBe(false);
      store.markExited('s-plain', 2, { kept: true, openAtQuit: 1 });
      expect(store.pendingOpenAtQuit.has('plain')).toBe(true);
      expect(store.holdsOpenAtQuit('plain', Date.now() + 10 * OPEN_AT_QUIT_TTL_MS)).toBe(true);
    });
  });

  describe('quit loop with the ledger over its soft cap (#855)', () => {
    async function seed(order: 'markFirst' | 'putFirst') {
      const { store } = await open(4);
      for (let i = 0; i < 6; i++) store.put(cap(`old${i}`, { exitedAt: 1 + i, kept: true }));
      const live = ['a', 'b', 'c', 'd'];
      for (const id of live) store.put(cap(id));
      for (const id of live) {
        const refresh = () => {
          const existing = store.get(id)!;
          store.put({ ...existing, sessionId: `s-${id}`, exitedAt: 100 });
        };
        if (order === 'markFirst') {
          store.markExited(`s-${id}`, 100, { kept: true, openAtQuit: 100 });
          refresh();
        } else {
          refresh();
          store.markExited(`s-${id}`, 100, { kept: true, openAtQuit: 100 });
        }
      }
      return { store, live };
    }

    it('keeps every open agent when kept + marker are written before the exitedAt refresh', async () => {
      const { store, live } = await seed('markFirst');
      for (const id of live) expect(store.get(id)).toMatchObject({ kept: true, openAtQuit: 100 });
    });

    it('loses entries when the exitedAt refresh lands first (the old, buggy order)', async () => {
      const { store, live } = await seed('putFirst');
      expect(live.filter((id) => store.get(id)?.openAtQuit != null).length).toBeLessThan(live.length);
    });
  });

  it('pendingOpenAtQuit add/remove/has', async () => {
    const { store } = await open();
    store.pendingOpenAtQuit.add('x');
    expect(store.pendingOpenAtQuit.has('x')).toBe(true);
    store.pendingOpenAtQuit.remove('x');
    expect(store.pendingOpenAtQuit.has('x')).toBe(false);
  });
});
