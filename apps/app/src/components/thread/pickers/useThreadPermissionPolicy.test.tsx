// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useThreadPermissionMode } from './useThreadPermissionMode.js';
import { useThreads, type ThreadListItem } from '../../../thread-store.js';
import { resetComposerSessions } from '../../composer/composer-session.js';
import { view } from '../../../lib/thread-permission-policy.test.js';

const full = { permissionMode: 'full', permissionScope: 'full', approvalReviewer: null, permissionEscalation: null, additionalWorkspaceWriteRoots: [], gitWritableRoots: [] };
const row = (policy?: ReturnType<typeof view> | null): ThreadListItem => ({
  id: 't1', projectId: 'p1', hostId: 'h1', environmentId: null, providerId: 'claude-code', status: 'running', title: 't',
  createdAt: 1, cwd: null, branchName: null, isWorktree: false, ...(policy !== undefined ? { permissionPolicy: policy } : {})
});
const update = vi.hoisted(() => vi.fn());
const stop = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/product-client.js', () => ({ product: { threads: { updateSettings: update, stop } } }));
const modes = ['accept-edits', 'auto', 'full'];
const mount = (extra: object = {}) => renderHook(() => useThreadPermissionMode({ threadId: 't1', supportedModes: modes, ...extra }));
const ok = (result: unknown, pv: unknown, extra: object = {}) => ({ status: 200, body: { ok: true, result, permissionPolicy: pv, ...extra } });

beforeEach(() => {
  localStorage.clear(); resetComposerSessions(); update.mockReset(); stop.mockReset().mockResolvedValue(undefined);
  useThreads.setState({ threads: [row(view())] });
});
afterEach(cleanup);

describe('useThreadPermissionMode on an existing thread', () => {
  it('narrowing dispatches settings with the expected revision and no confirm', async () => {
    update.mockResolvedValue(ok({ status: 'applied', revision: 2, effective: { ...full, permissionMode: 'auto', permissionScope: 'workspace', approvalReviewer: 'automatic', permissionEscalation: 'ask' }, interrupted: false, cancelledRequestIds: ['a'] },
      view({ revision: 2, applied: 'auto', requested: 'auto' })));
    useThreads.setState({ threads: [row(view({ applied: 'full', requested: 'full' }))] });
    const { result } = mount();
    expect(result.current.sendPermissionMode).toBeUndefined();
    act(() => result.current.setPermissionMode('auto'));
    expect(result.current.policy!.confirm).toBeNull();
    await waitFor(() => expect(result.current.policy!.description.detail).toMatch(/1 pending approval was cancelled/));
    expect(update).toHaveBeenCalledWith('t1', { permissionMode: 'auto', expectedRevision: 1 });
    expect(useThreads.getState().threads[0]!.permissionPolicy?.applied).toBe('auto');
  });

  it('Full goes straight to main (one native prompt), passing only a copy hint', async () => {
    update.mockResolvedValue(ok({ status: 'applied', revision: 2, effective: full, interrupted: false, cancelledRequestIds: [] }, view({ revision: 2, applied: 'full', requested: 'full' })));
    const { result } = mount({ hasPendingApproval: true });
    act(() => result.current.setPermissionMode('full'));
    expect(result.current.policy!.confirm).toBeNull();
    await waitFor(() => expect(result.current.policy!.description.applying).toBe(false));
    expect(update).toHaveBeenCalledWith('t1', { permissionMode: 'full', expectedRevision: 1, hasPendingApproval: true });
    expect(update.mock.calls[0]![1]).not.toHaveProperty('confirmedFull');
  });

  it('Full without a pending approval sends no copy hint', async () => {
    update.mockResolvedValue(ok({ status: 'applied', revision: 2, effective: full, interrupted: false, cancelledRequestIds: [] }, view({ revision: 2, applied: 'full', requested: 'full' })));
    const { result } = mount();
    act(() => result.current.setPermissionMode('full'));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update).toHaveBeenCalledWith('t1', { permissionMode: 'full', expectedRevision: 1 });
  });

  it('a declined native Full Access prompt changes nothing and shows no error', async () => {
    update.mockResolvedValue({ status: 0, body: null, cancelled: true });
    const { result } = mount();
    const before = useThreads.getState().threads[0]!.permissionPolicy;
    act(() => result.current.setPermissionMode('full'));
    await waitFor(() => expect(update).toHaveBeenCalled());
    await waitFor(() => expect(result.current.policy!.description.applying).toBe(false));
    expect(result.current.policy!.description.error).toBeFalsy();
    expect(result.current.policy!.description.actions ?? []).toHaveLength(0);
    expect(useThreads.getState().threads[0]!.permissionPolicy).toEqual(before);
  });

  it('ignores picks of the applied mode, invalid values, and picks while applying', () => {
    const { result } = mount();
    act(() => result.current.setPermissionMode('accept-edits'));
    act(() => result.current.setPermissionMode('bogus'));
    act(() => useThreads.setState({ threads: [row(view({ status: 'applying', requested: 'auto' }))] }));
    act(() => result.current.setPermissionMode('auto'));
    expect(update).not.toHaveBeenCalled();
  });

  it('restart-required: confirm, stop, then retry settings', async () => {
    useThreads.setState({ threads: [row(view({ status: 'restart-required', requested: 'auto' }))] });
    update.mockResolvedValue(ok({ status: 'offline', revision: 3 }, view({ revision: 3, status: 'offline', requested: 'auto' })));
    const { result } = mount();
    act(() => result.current.policy!.runAction('restart'));
    expect(result.current.policy!.confirm).toMatchObject({ kind: 'restart', okLabel: 'Restart and apply' });
    act(() => result.current.policy!.confirmOk());
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(stop).toHaveBeenCalledWith('t1');
  });

  it('failure keeps showing the applied mode, retry re-sends, dismiss clears', async () => {
    update.mockResolvedValueOnce(ok({ status: 'failed', revision: 2, reason: 'nope' }, view({ revision: 2, status: 'failed', requested: 'auto', reason: 'nope' })));
    const { result } = mount();
    act(() => result.current.setPermissionMode('auto'));
    await waitFor(() => expect(result.current.policy!.description.error).toMatch(/Couldn't confirm Approve for me/));
    expect(result.current.policy!.description.displayMode).toBe('accept-edits');
    update.mockResolvedValueOnce(ok({ status: 'applied-next-turn', revision: 3, effective: full }, view({ revision: 3, status: 'applied-next-turn', requested: 'auto' })));
    act(() => result.current.policy!.runAction('retry'));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.policy!.description.chip?.label).toBe('Approve for me (next turn)'));
    act(() => result.current.policy!.runAction('dismiss'));
    expect(result.current.policy!.description.chip).toBeNull();
  });

  it('conflicts and transport failures become retryable notices', async () => {
    update.mockResolvedValueOnce({ status: 409, body: { error: 'settings_applying', message: 'm', permissionPolicy: view({ revision: 2 }) } });
    const { result } = mount();
    act(() => result.current.setPermissionMode('auto'));
    await waitFor(() => expect(result.current.policy!.description.error).toMatch(/still applying/));
    update.mockResolvedValueOnce({ status: 409, body: { error: 'revision_conflict', message: 'm', permissionPolicy: null } });
    act(() => result.current.policy!.runAction('retry'));
    await waitFor(() => expect(result.current.policy!.description.error).toMatch(/changed somewhere else/));
    update.mockResolvedValueOnce({ status: 403, body: null });
    act(() => result.current.policy!.runAction('retry'));
    await waitFor(() => expect(result.current.policy!.description.error).toMatch(/desktop app/));
    update.mockRejectedValueOnce(new Error('boom'));
    act(() => result.current.policy!.runAction('retry'));
    await waitFor(() => expect(result.current.policy!.description.error).toBe('boom'));
    update.mockRejectedValueOnce('x');
    act(() => result.current.policy!.runAction('retry'));
    await waitFor(() => expect(result.current.policy!.description.error).toMatch(/could not be sent/));
  });

  it('unsupported with no row keeps the pick as the next-message launch value', async () => {
    useThreads.setState({ threads: [row(null)] });
    update.mockResolvedValue(ok({ status: 'unsupported', reason: 'r' }, null, { fallback: 'next-message' }));
    const { result } = mount({ initialPermissionMode: 'accept-edits' });
    expect(result.current.sendPermissionMode).toBe('accept-edits');
    expect(result.current.policy!.description.chip?.label).toBe('Unconfirmed');
    act(() => result.current.setPermissionMode('auto'));
    await waitFor(() => expect(result.current.policy!.description.chip?.label).toBe('Applies on your next message'));
    expect(update).toHaveBeenCalledWith('t1', { permissionMode: 'auto' });
    expect(result.current.permissionMode).toBe('auto');
  });

  it('restart into Full Access: an unconfirmed confirmOnly response does not stop the thread', async () => {
    useThreads.setState({ threads: [row(view({ status: 'restart-required', requested: 'full' }))] });
    update.mockResolvedValue({ status: 500, body: { error: 'thread_settings_failed' } });
    const { result } = mount();
    act(() => result.current.policy!.runAction('restart'));
    act(() => result.current.policy!.confirmOk());
    await waitFor(() => expect(update).toHaveBeenCalledWith('t1', { permissionMode: 'full', confirmOnly: true }));
    await waitFor(() => expect(result.current.policy!.description.applying).toBe(false));
    expect(stop).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
    expect(result.current.policy!.description.error).toMatch(/could not be confirmed/);
  });

  it('a request that settles after switching threads does not touch the new thread', async () => {
    let release!: (value: unknown) => void;
    update.mockReturnValueOnce(new Promise((resolve) => { release = resolve; })).mockReturnValueOnce(new Promise(() => {}));
    useThreads.setState({ threads: [row(view()), { ...row(view()), id: 't2' }] });
    const hook = renderHook(({ id }) => useThreadPermissionMode({ threadId: id, supportedModes: modes }), { initialProps: { id: 't1' } });
    act(() => hook.result.current.setPermissionMode('auto'));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    hook.rerender({ id: 't2' });
    act(() => hook.result.current.setPermissionMode('full'));
    expect(update).toHaveBeenCalledTimes(2);
    await act(async () => { release({ status: 200, body: { ok: true, result: { status: 'applied', revision: 2, effective: full, interrupted: false, cancelledRequestIds: [] }, permissionPolicy: view({ revision: 2, applied: 'auto', requested: 'auto' }) } }); });
    // t2's own change is still in flight: its pending guard and Applying state survive t1 settling.
    expect(hook.result.current.policy!.description.applying).toBe(true);
    act(() => hook.result.current.setPermissionMode('accept-edits'));
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('has no policy without a thread', () => {
    const { result } = renderHook(() => useThreadPermissionMode({ supportedModes: modes }));
    expect(result.current.policy).toBeNull();
  });
});
