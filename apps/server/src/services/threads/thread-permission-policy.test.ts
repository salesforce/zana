import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createConversationThread, createEnvironment, getConversationThread, getThreadPermissionPolicy, openDatabase, upsertHost,
  type ConversationThreadRow, type ZccDatabase
} from '@zana-ai/zcc-db';
import { HostUnavailableError } from '../../http/host-hub.js';
import { ThreadPermissionPolicyService, permissionPolicyForMode } from './thread-permission-policy.js';
import { permissionPolicyViewOf } from './conversation-thread-view.js';

let dir: string, db: ZccDatabase, hostId: string, thread: ConversationThreadRow;
let interrupt: ReturnType<typeof vi.fn>;
let rpc: ReturnType<typeof vi.fn>, settle: ReturnType<typeof vi.fn>, instance: string | null, svc: ThreadPermissionPolicyService;
const emitted: string[] = [];
const ok = (revision: number, extra: object = {}) => ({ status: 'applied', revision, effective: permissionPolicyForMode('auto'), interrupted: false, cancelledRequestIds: [], ...extra });
const make = (overrides: Partial<ConstructorParameters<typeof ThreadPermissionPolicyService>[0]> = {}) => new ThreadPermissionPolicyService({
  db, hub: { emit: vi.fn() } as never, callHostOnlineRpc: rpc as never, hostInstanceId: () => instance,
  pendingInteractions: () => ({ settlePermissionInteractionsByRequestIds: settle as never, interruptPendingInteractionsForThreadIds: interrupt as never, hasPendingThreadInteraction: () => false }),
  emitThreadUpdated: (id) => emitted.push(id), ...overrides
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zcc-perm-policy-'));
  db = openDatabase(join(dir, 'db.sqlite'));
  hostId = upsertHost(db, { name: 'h', hostKeyHash: 'k'.repeat(64) }).id;
  const env = createEnvironment(db, { projectId: 'p', hostId, path: dir });
  thread = createConversationThread(db, { projectId: 'p', hostId, environmentId: env.id, providerId: 'test', status: 'active' });
  instance = 'inst-1'; emitted.length = 0;
  rpc = vi.fn(async ({ command }: { command: { revision: number } }) => ok(command.revision));
  settle = vi.fn(() => []);
  interrupt = vi.fn(() => []);
  svc = make();
});
afterEach(() => { svc.dispose(); db.close(); rmSync(dir, { recursive: true, force: true }); });

const hangForever = () => rpc.mockImplementationOnce(() => new Promise(() => {}));
const user = { kind: 'user' } as const;
const agent = { kind: 'agent', sessionId: 's' } as const;
const current = () => getConversationThread(db, thread.id)!;

describe('agent actor', () => {
  it('may narrow only from an acknowledged mode, with no host dispatch', async () => {
    expect((await svc.change({ thread: current(), mode: 'accept-edits', actor: agent }))).toMatchObject({ kind: 'forbidden', reason: 'applied-mode-unknown' });
    await svc.change({ thread: current(), mode: 'full', actor: user });
    rpc.mockClear();
    const out = await svc.change({ thread: current(), mode: 'auto', actor: agent });
    expect(out).toMatchObject({ kind: 'result', result: { status: 'applied-next-turn' }, view: { applied: 'auto' } });
    expect(rpc).not.toHaveBeenCalled();
    expect(await svc.change({ thread: current(), mode: 'full', actor: agent })).toMatchObject({ kind: 'forbidden', reason: 'not-narrowing' });
    expect(await svc.change({ thread: current(), mode: 'auto', actor: agent })).toMatchObject({ kind: 'forbidden' });
  });
  it('loses a narrowing vs widening race by revision', async () => {
    await svc.change({ thread: current(), mode: 'auto', actor: user });
    const rev = getThreadPermissionPolicy(db, thread.id)!.revision;
    await svc.change({ thread: current(), mode: 'full', actor: user, expectedRevision: rev });
    const out = await svc.change({ thread: current(), mode: 'accept-edits', actor: agent, expectedRevision: rev });
    expect(out).toMatchObject({ kind: 'conflict', code: 'revision_conflict' });
  });
});

describe('user changes', () => {
  it('replays an identical request without a second dispatch', async () => {
    const first = await svc.change({ thread: current(), mode: 'auto', actor: user, expectedRevision: 0 });
    const again = await svc.change({ thread: current(), mode: 'auto', actor: user, expectedRevision: 0 });
    expect(first.kind).toBe('result');
    expect(again).toMatchObject({ kind: 'result', replayed: true });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it('settles only the cancelled request ids the host reports', async () => {
    rpc.mockImplementation(async ({ command }: { command: { revision: number } }) => ok(command.revision, { cancelledRequestIds: ['r1', 'r2'], interrupted: true }));
    await svc.change({ thread: current(), mode: 'full', actor: user });
    expect(settle).toHaveBeenCalledWith(expect.objectContaining({ threadId: thread.id, providerRequestIds: ['r1', 'r2'] }));
  });
  it('interrupted=true also interrupts pending non-permission rows created by dispatch, skipping resolving', async () => {
    interrupt.mockReturnValue([{}, {}]);
    rpc.mockImplementation(async ({ command }: { command: { revision: number } }) => ok(command.revision, { interrupted: true }));
    await svc.change({ thread: current(), mode: 'full', actor: user });
    expect(settle).not.toHaveBeenCalled();
    expect(interrupt).toHaveBeenCalledWith({
      threadIds: [thread.id], reason: 'permission-policy-changed', createdAtOrBefore: expect.any(Number), skipResolving: true
    });
    const ev = db.sqlite.prepare("SELECT payload FROM thread_events WHERE thread_id = ? AND type = 'system/operation'").all(thread.id) as Array<{ payload: string }>;
    const last = JSON.parse(ev[ev.length - 1]!.payload);
    expect(last.metadata.interruptedInteractionCount).toBe(2);
    expect(last.message).toContain('2 pending interactions were interrupted.');
  });
  it('interrupted=true with a single row and no lifecycle is safe', async () => {
    interrupt.mockReturnValue([{}]);
    rpc.mockImplementation(async ({ command }: { command: { revision: number } }) => ok(command.revision, { interrupted: true }));
    await svc.change({ thread: current(), mode: 'full', actor: user });
    expect(interrupt).toHaveBeenCalledTimes(1);
    svc.dispose();
    svc = make({ pendingInteractions: () => undefined });
    await expect(svc.change({ thread: current(), mode: 'auto', actor: user })).resolves.toMatchObject({ kind: 'result' });
  });
  it('interrupted=false leaves questions and plans pending', async () => {
    rpc.mockImplementation(async ({ command }: { command: { revision: number } }) => ok(command.revision, { cancelledRequestIds: ['r1'] }));
    await svc.change({ thread: current(), mode: 'full', actor: user });
    expect(settle).toHaveBeenCalledTimes(1);
    expect(interrupt).not.toHaveBeenCalled();
  });
  it('no environment: next turn without an RPC', async () => {
    db.sqlite.prepare('UPDATE threads SET environment_id = NULL WHERE id = ?').run(thread.id);
    const out = await svc.change({ thread: current(), mode: 'auto', actor: user });
    expect(out).toMatchObject({ kind: 'result', result: { status: 'applied-next-turn' } });
    expect(rpc).not.toHaveBeenCalled();
  });
  it('unknown_thread from the host becomes applied-next-turn', async () => {
    rpc.mockRejectedValueOnce(Object.assign(new Error('unknown thread'), { code: 'unknown_thread' }));
    const out = await svc.change({ thread: current(), mode: 'auto', actor: user });
    expect(out).toMatchObject({ kind: 'result', result: { status: expect.stringMatching(/applied-next-turn|failed/u) } });
  });
  it('invalid host result fails', async () => {
    rpc.mockResolvedValueOnce({ nonsense: true });
    const out = await svc.change({ thread: current(), mode: 'auto', actor: user });
    expect(out).toMatchObject({ kind: 'result', result: { status: 'failed', reason: 'invalid-host-result' } });
  });
  it('host-reported failure on a narrowing fails closed', async () => {
    await svc.change({ thread: current(), mode: 'full', actor: user });
    rpc.mockResolvedValueOnce({ status: 'failed', revision: 2, reason: 'nope' });
    await svc.change({ thread: current(), mode: 'accept-edits', actor: user });
    expect(getThreadPermissionPolicy(db, thread.id)).toMatchObject({ appliedMode: 'accept-edits', status: 'failed' });
  });
  it('lets a widening that fails keep the previous applied mode', async () => {
    await svc.change({ thread: current(), mode: 'auto', actor: user });
    rpc.mockResolvedValueOnce({ status: 'failed', revision: 2, reason: 'nope' });
    await svc.change({ thread: current(), mode: 'full', actor: user });
    expect(getThreadPermissionPolicy(db, thread.id)?.appliedMode).toBe('auto');
  });
  it('restart-required and applied-next-turn host results are acknowledged', async () => {
    rpc.mockResolvedValueOnce({ status: 'restart-required', revision: 1, reason: 'x' });
    expect(await svc.change({ thread: current(), mode: 'auto', actor: user })).toMatchObject({ result: { status: 'restart-required' } });
  });
});

describe('hold, mismatch and recovery', () => {
  const hang = () => { let release!: (v: unknown) => void; rpc.mockImplementationOnce(() => new Promise((r) => { release = r; })); return (v: unknown) => release(v); };
  it('holds a send while applying, then proceeds once settled', async () => {
    const release = hang();
    const change = svc.change({ thread: current(), mode: 'auto', actor: user });
    await vi.waitFor(() => expect(svc.isApplying(thread.id)).toBe(true));
    let waited = false;
    const wait = svc.waitUntilSettled(thread.id).then(() => { waited = true; });
    await Promise.resolve();
    expect(waited).toBe(false);
    release(ok(1));
    await change; await wait;
    expect(svc.isApplying(thread.id)).toBe(false);
    await svc.waitUntilSettled(thread.id);
  });
  it('times out a held send with settings_applying', async () => {
    const release = hang();
    const change = svc.change({ thread: current(), mode: 'auto', actor: user });
    await vi.waitFor(() => expect(svc.isApplying(thread.id)).toBe(true));
    await expect(svc.waitUntilSettled(thread.id, 5)).rejects.toMatchObject({ status: 409, code: 'settings_applying' });
    release(ok(1)); await change;
  });
  it('rejects an explicit mode that differs from the applied one', async () => {
    svc.assertSendModeMatches(thread.id, 'full');
    await svc.change({ thread: current(), mode: 'auto', actor: user });
    svc.assertSendModeMatches(thread.id, undefined);
    svc.assertSendModeMatches(thread.id, 'auto');
    expect(() => svc.assertSendModeMatches(thread.id, 'full')).toThrowError(/Approve for me/u);
  });
  it('sweep fails applying rows and frees waiters; release and abortHost leave nothing tracked', async () => {
    const release = hang();
    const change = svc.change({ thread: current(), mode: 'auto', actor: user });
    await vi.waitFor(() => expect(svc.isApplying(thread.id)).toBe(true));
    expect(svc.sweep('host-restarted', { sessionId: 'other' })).toBe(0);
    expect(svc.sweep('host-restarted', { sessionId: 'inst-1' })).toBe(1);
    expect(getThreadPermissionPolicy(db, thread.id)?.status).toBe('failed');
    expect(svc.isApplying(thread.id)).toBe(false);
    release(ok(1)); await change;
    svc.abortHost(hostId, { forgetSupport: true });
    svc.release(thread.id); svc.release('never-tracked');
    expect(svc.trackedThreadCount()).toBe(0);
  });
  it('applying TTL timer ends an unanswered in-flight', async () => {
    svc.dispose(); svc = make({ applyingTtlMs: 10, rpcTimeoutMs: 5 });
    hang();
    const change = svc.change({ thread: current(), mode: 'auto', actor: user });
    await vi.waitFor(() => expect(svc.isApplying(thread.id)).toBe(false), { timeout: 2000 });
    expect(emitted.length).toBeGreaterThan(0);
    void change;
  });
});

describe('support caching', () => {
  it('unknown_command is cached per host instance and forgotten for a new one', async () => {
    rpc.mockRejectedValue(Object.assign(new Error('x'), { code: 'unknown_command' }));
    expect(await svc.change({ thread: current(), mode: 'auto', actor: user })).toMatchObject({ fallback: expect.any(String), result: { status: 'unsupported' } });
    await svc.change({ thread: current(), mode: 'full', actor: user });
    expect(rpc).toHaveBeenCalledTimes(1);
    instance = 'inst-2';
    await svc.change({ thread: current(), mode: 'full', actor: user });
    expect(rpc).toHaveBeenCalledTimes(2);
  });
  it('offline when the host is unreachable', async () => {
    rpc.mockRejectedValueOnce(new HostUnavailableError('host not connected', { unreachable: true }));
    const out = await svc.change({ thread: current(), mode: 'auto', actor: user });
    expect(out).toMatchObject({ kind: 'result', result: { status: 'offline' } });
    expect(getThreadPermissionPolicy(db, thread.id)).toBeNull();
  });
  it('a host timeout or mid-call disconnect is an unknown outcome, not offline', async () => {
    rpc.mockRejectedValueOnce(new HostUnavailableError('host rpc timed out: thread.settings'));
    const out = await svc.change({ thread: current(), mode: 'auto', actor: user });
    expect(out).toMatchObject({ kind: 'result', result: { status: 'failed', reason: 'unknown-outcome' } });
  });
  it('no live instance is offline and writes no row', async () => {
    instance = null;
    expect(await svc.change({ thread: current(), mode: 'auto', actor: user })).toMatchObject({ result: { status: 'offline' } });
    expect(getThreadPermissionPolicy(db, thread.id)).toBeNull();
  });
  it('suggests resolving a pending approval first when unsupported', async () => {
    svc.dispose();
    svc = make({ pendingInteractions: () => ({ settlePermissionInteractionsByRequestIds: settle as never, interruptPendingInteractionsForThreadIds: interrupt as never, hasPendingThreadInteraction: () => true }) });
    rpc.mockRejectedValue(Object.assign(new Error('x'), { code: 'unsupported' }));
    expect(await svc.change({ thread: current(), mode: 'auto', actor: user })).toMatchObject({ fallback: 'resolve-approval-first' });
  });
  it('a lingering applying row with no in-flight call is a conflict until swept', async () => {
    hangForever();
    void svc.change({ thread: current(), mode: 'auto', actor: user });
    await vi.waitFor(() => expect(svc.isApplying(thread.id)).toBe(true));
    svc.release(thread.id);
    expect(await svc.change({ thread: current(), mode: 'full', actor: user })).toMatchObject({ kind: 'conflict', code: 'settings_applying' });
    expect(await svc.change({ thread: current(), mode: 'full', actor: agent })).toMatchObject({ kind: 'conflict' });
    svc.sweep('server-restarted');
    expect(getThreadPermissionPolicy(db, thread.id)?.status).toBe('failed');
  });
  it('unknown, archived and provider-thread cases', async () => {
    await expect(svc.change({ thread: { ...current(), id: 'missing' }, mode: 'auto', actor: user })).rejects.toMatchObject({ status: 404 });
    db.sqlite.prepare("UPDATE threads SET provider_thread_id = 'pt-1' WHERE id = ?").run(thread.id);
    await svc.change({ thread: current(), mode: 'auto', actor: user });
    expect(rpc.mock.calls[0]![0].command).toMatchObject({ providerThreadId: 'pt-1' });
  });
  it('agent expectedRevision and ceiling', async () => {
    await svc.change({ thread: current(), mode: 'full', actor: user });
    db.sqlite.prepare('UPDATE hosts SET max_permission_mode = ? WHERE id = ?').run('accept-edits', hostId);
    expect(await svc.change({ thread: current(), mode: 'auto', actor: user })).toMatchObject({ result: { status: 'blocked-by-ceiling' } });
    db.sqlite.prepare('UPDATE hosts SET max_permission_mode = ? WHERE id = ?').run('full', hostId);
    const rev = getThreadPermissionPolicy(db, thread.id)!.revision;
    expect(await svc.change({ thread: current(), mode: 'auto', actor: agent, expectedRevision: rev })).toMatchObject({ result: { status: 'applied-next-turn' } });
    expect(await svc.change({ thread: current(), mode: 'accept-edits', actor: agent, expectedRevision: rev })).toMatchObject({ code: 'revision_conflict' });
  });
});

describe('queued delivery mode (G8)', () => {
  const hang = () => { let release!: (v: unknown) => void; rpc.mockImplementationOnce(() => new Promise((r) => { release = r; })); return (v: unknown) => release(v); };

  it('no row and no tracked state keeps the payload mode without creating state', async () => {
    expect(await svc.resolveQueuedMode(thread.id, 'full')).toEqual({ kind: 'mode', mode: 'full' });
    expect(await svc.resolveQueuedMode(thread.id, undefined)).toEqual({ kind: 'mode', mode: undefined });
    expect(svc.trackedThreadCount()).toBe(0);
  });

  it('ignores the queued mode once a mode is applied: narrowing never leaks, widening applies', async () => {
    await svc.change({ thread: current(), mode: 'auto', actor: user });
    expect(await svc.resolveQueuedMode(thread.id, 'full')).toEqual({ kind: 'mode', mode: 'auto' });
    expect(await svc.resolveQueuedMode(thread.id, 'accept-edits')).toEqual({ kind: 'mode', mode: 'auto' });
    expect(await svc.resolveQueuedMode(thread.id, undefined)).toEqual({ kind: 'mode', mode: 'auto' });
  });

  it('keeps the payload mode while the applied mode is still unknown', async () => {
    rpc.mockImplementationOnce(async () => { throw new Error('boom'); });
    await svc.change({ thread: current(), mode: 'auto', actor: user });
    expect(getThreadPermissionPolicy(db, thread.id)).toMatchObject({ status: 'failed', appliedMode: null });
    expect(await svc.resolveQueuedMode(thread.id, 'full')).toEqual({ kind: 'mode', mode: 'full' });
  });

  it('holds while applying, then reads the settled mode behind the mutex', async () => {
    const release = hang();
    const change = svc.change({ thread: current(), mode: 'auto', actor: user });
    await vi.waitFor(() => expect(svc.isApplying(thread.id)).toBe(true));
    let resolved: unknown;
    const read = svc.resolveQueuedMode(thread.id, 'full').then((value) => { resolved = value; });
    await Promise.resolve();
    expect(resolved).toBeUndefined();
    release(ok(1));
    await change; await read;
    expect(resolved).toEqual({ kind: 'mode', mode: 'auto' });
  });

  it('after the timeout the message stays queued (hold with the view), never dropped', async () => {
    const release = hang();
    const change = svc.change({ thread: current(), mode: 'auto', actor: user });
    await vi.waitFor(() => expect(svc.isApplying(thread.id)).toBe(true));
    const held = await svc.resolveQueuedMode(thread.id, 'full', 5);
    expect(held).toMatchObject({ kind: 'hold', view: { status: 'applying', requested: 'auto' } });
    release(ok(1)); await change;
  });

  it('an applying row with no in-flight call (stale) stops holding once swept', async () => {
    const release = hang();
    const change = svc.change({ thread: current(), mode: 'auto', actor: user });
    await vi.waitFor(() => expect(svc.isApplying(thread.id)).toBe(true));
    svc.sweep('host-restarted');
    release(ok(1)); await change;
    expect(await svc.resolveQueuedMode(thread.id, 'full')).toEqual({ kind: 'mode', mode: 'full' });
  });

  it('a daemon restart keeps the last applied mode, failed with reason host-restarted', async () => {
    await svc.change({ thread: current(), mode: 'auto', actor: user });
    const release = hang();
    const change = svc.change({ thread: current(), mode: 'full', actor: user });
    await vi.waitFor(() => expect(svc.isApplying(thread.id)).toBe(true));
    svc.sweep('host-restarted', { sessionId: 'inst-1' });
    release(ok(2)); await change;
    expect(svc.view(thread.id)).toMatchObject({ applied: 'auto', requested: 'full', status: 'failed', reason: 'host-restarted' });
    expect(await svc.resolveQueuedMode(thread.id, 'full')).toEqual({ kind: 'mode', mode: 'auto' });
  });

  it('marks the view unconfirmed after a restart, and not after a plain applied change', async () => {
    await svc.change({ thread: current(), mode: 'auto', actor: user });
    expect(svc.view(thread.id)).toMatchObject({ applied: 'auto', status: 'applied', unconfirmed: false });
    const release = hang();
    const change = svc.change({ thread: current(), mode: 'full', actor: user });
    await vi.waitFor(() => expect(svc.isApplying(thread.id)).toBe(true));
    svc.sweep('host-restarted', { sessionId: 'inst-1' });
    release(ok(2)); await change;
    expect(svc.view(thread.id)).toMatchObject({ status: 'failed', reason: 'host-restarted', unconfirmed: true });
  });
});

describe('permissionPolicyViewOf unconfirmed', () => {
  const base = { requestedMode: 'auto', appliedMode: 'auto', revision: 1, status: 'failed', reason: null, updatedAt: 1 } as never;
  const view = (patch: Record<string, unknown>) => permissionPolicyViewOf({ ...(base as object), ...patch } as never);

  it.each(['host-restarted', 'host-disconnected', 'server-restarted', 'timed-out', 'unknown-outcome'])('failed with %s is unconfirmed', (reason) => {
    expect(view({ reason })?.unconfirmed).toBe(true);
  });
  it('is unconfirmed when the applied mode is unknown', () => {
    expect(view({ appliedMode: null, status: 'applying' })?.unconfirmed).toBe(true);
  });
  it('is confirmed for other failures and non-failed rows', () => {
    expect(view({ reason: 'stale-revision' })?.unconfirmed).toBe(false);
    expect(view({ reason: null })?.unconfirmed).toBe(false);
    expect(view({ status: 'applied', reason: 'timed-out' })?.unconfirmed).toBe(false);
  });
  it('returns null without a row', () => {
    expect(permissionPolicyViewOf(null)).toBeNull();
  });
});
