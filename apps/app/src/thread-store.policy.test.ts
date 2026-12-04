import { beforeEach, describe, expect, it } from 'vitest';
import { mergeThreadRoster, useThreads, type ThreadListItem } from './thread-store.js';
import { view } from './lib/thread-permission-policy.test.js';

const row = (over: Partial<ThreadListItem> = {}): ThreadListItem => ({
  id: 't1', projectId: 'p1', hostId: 'h1', environmentId: null, providerId: 'claude-code', status: 'idle', title: 't',
  createdAt: 1, cwd: null, branchName: null, isWorktree: false, ...over
});

describe('thread permission policy in the roster', () => {
  beforeEach(() => useThreads.setState({ threads: [row()] }));
  it('applies a view, then ignores an older revision from a late event', () => {
    useThreads.getState().applyPermissionPolicy('t1', view({ revision: 3, applied: 'full', requested: 'full' }));
    expect(useThreads.getState().threads[0]!.permissionPolicy?.applied).toBe('full');
    useThreads.getState().applyPermissionPolicy('t1', view({ revision: 2 }));
    expect(useThreads.getState().threads[0]!.permissionPolicy?.revision).toBe(3);
    const before = useThreads.getState().threads;
    useThreads.getState().applyPermissionPolicy('t1', view({ revision: 3, applied: 'full', requested: 'full' }));
    expect(useThreads.getState().threads).toBe(before);
  });
  it('a settled lower-revision response clears a held applying view; null clears it too', () => {
    useThreads.setState({ threads: [row({ permissionPolicy: view({ revision: 5, status: 'applying', requested: 'full' }) })] });
    useThreads.getState().applyPermissionPolicy('t1', view({ revision: 3, status: 'applied' }));
    expect(useThreads.getState().threads[0]!.permissionPolicy).toMatchObject({ revision: 3, status: 'applied' });
    useThreads.setState({ threads: [row({ permissionPolicy: view({ revision: 5, status: 'applying' }) })] });
    useThreads.getState().applyPermissionPolicy('t1', null);
    expect(useThreads.getState().threads[0]!.permissionPolicy).toBeNull();
  });
  it('a stale applying view does not replace a held applying view', () => {
    const held = view({ revision: 5, status: 'applying' });
    useThreads.setState({ threads: [row({ permissionPolicy: held })] });
    useThreads.getState().applyPermissionPolicy('t1', view({ revision: 4, status: 'applying' }));
    expect(useThreads.getState().threads[0]!.permissionPolicy).toBe(held);
  });
  it('ignores unknown threads and null views', () => {
    const before = useThreads.getState().threads;
    useThreads.getState().applyPermissionPolicy('nope', view());
    useThreads.getState().applyPermissionPolicy('t1', null);
    expect(useThreads.getState().threads).toBe(before);
  });
  it('merges a polled thread without regressing the held policy', () => {
    const held = [row({ permissionPolicy: view({ revision: 4 }) })];
    const merged = mergeThreadRoster(held, row({ permissionPolicy: view({ revision: 1, status: 'failed' }) }));
    expect(merged[0]!.permissionPolicy?.revision).toBe(4);
    const upgraded = mergeThreadRoster(held, row({ permissionPolicy: view({ revision: 5 }) }));
    expect(upgraded[0]!.permissionPolicy?.revision).toBe(5);
  });
  it('clears an applying view when the server abandons the change (offline, unsupported)', () => {
    useThreads.setState({ threads: [row({ permissionPolicy: view({ revision: 2, status: 'applying', requested: 'auto' }) })] });
    useThreads.getState().applyPermissionPolicy('t1', null);
    expect(useThreads.getState().threads[0]!.permissionPolicy).toBeNull();
    useThreads.setState({ threads: [row({ permissionPolicy: view({ revision: 2, status: 'applying', requested: 'auto' }) })] });
    useThreads.getState().applyPermissionPolicy('t1', view({ revision: 1 }));
    expect(useThreads.getState().threads[0]!.permissionPolicy?.status).toBe('applied');
    expect(useThreads.getState().threads[0]!.permissionPolicy?.revision).toBe(1);
  });
  it('an explicit null from the server clears a held applying view but absent keeps it', () => {
    const held = [row({ permissionPolicy: view({ revision: 2, status: 'applying' }) })];
    expect(mergeThreadRoster(held, row({ permissionPolicy: null }))[0]!.permissionPolicy).toBeNull();
    expect(mergeThreadRoster(held, row())[0]!.permissionPolicy?.status).toBe('applying');
  });
});
