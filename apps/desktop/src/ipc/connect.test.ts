import { IPC } from '@zana-ai/zcc-desktop-contract';
import { expect, it, vi } from 'vitest';
import type { SharedClient } from '../window/shared-client.js';
import type { IpcCtx } from './ctx.js';
import { registerConnectIpc } from './connect.js';
import { registerProjectAssets } from './project-assets.js';

vi.mock('./project-assets.js', () => ({ registerProjectAssets: vi.fn() }));

function fixture() {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const errors = new Map<string, (error: unknown) => unknown>();
  const handle = ((channel: string, handler: (...args: unknown[]) => unknown, rethrow: (error: unknown) => unknown) => {
    handlers.set(channel, handler);
    errors.set(channel, rethrow);
  }) as IpcCtx['safeHandleFromWindow'];
  const client = {
    instances: vi.fn(), account: vi.fn(), signIn: vi.fn(), cancelSignIn: vi.fn(),
    openAccount: vi.fn(), select: vi.fn(), local: vi.fn(), signOut: vi.fn()
  };
  const send = vi.fn();
  const fetch = vi.fn<typeof globalThis.fetch>();
  registerConnectIpc(handle, client as unknown as SharedClient, {
    store: { listProjects: () => [{ id: 'project', name: 'Project' }] },
    windows: { get: id => id === 1 ? { projectId: 'project' } : undefined },
    terminals: { getSession: id => id === 'session' ? { projectId: 'local-project' } : undefined },
    serverUrl: () => 'http://127.0.0.1:9000/',
    fetch, send
  });
  const assetDeps = vi.mocked(registerProjectAssets).mock.lastCall![2];
  return { handlers, errors, client, fetch, send, assetDeps };
}

it('resolves projects, calling window scope and trusted thread identity', async () => {
  const { assetDeps, fetch, send } = fixture();
  expect(assetDeps.project('project')?.name).toBe('Project');
  expect(assetDeps.project('missing')).toBeUndefined();
  expect(assetDeps.scope(1)).toBe('project');
  expect(assetDeps.scope(2)).toBeUndefined();
  await expect(assetDeps.threadProject('session')).resolves.toBe('local-project');
  expect(fetch).not.toHaveBeenCalled();
  fetch.mockResolvedValueOnce(Response.json({ thread: { id: 'thread/1', projectId: 'project' } }));
  await expect(assetDeps.threadProject('thread/1')).resolves.toBe('project');
  expect(fetch).toHaveBeenCalledWith(new URL('http://127.0.0.1:9000/api/v1/threads/thread%2F1'), {
    redirect: 'error', signal: expect.any(AbortSignal)
  });
  fetch.mockResolvedValueOnce(Response.json({ thread: { id: 'different', projectId: 'project' } }));
  await expect(assetDeps.threadProject('thread/1')).resolves.toBeUndefined();
  fetch.mockResolvedValueOnce(Response.json({}));
  await expect(assetDeps.threadProject('thread/1')).resolves.toBeUndefined();
  const cancel = vi.fn();
  fetch.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { status: 404 }));
  await expect(assetDeps.threadProject('thread/1')).resolves.toBeUndefined();
  expect(cancel).toHaveBeenCalledOnce();
  fetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
  await expect(assetDeps.threadProject('thread/1')).resolves.toBeUndefined();
  assetDeps.changed();
  expect(send).toHaveBeenCalledWith(IPC.projectAssets.changed, false);
});

it('forwards account operations and invalidates assets only after account changes', async () => {
  const { handlers, errors, client, send } = fixture();
  const invoke = async (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
  await invoke(IPC.sharedClient.list);
  await invoke(IPC.sharedClient.account);
  await invoke(IPC.sharedClient.cancelSignIn);
  await invoke(IPC.sharedClient.openAccount);
  await invoke(IPC.sharedClient.local);
  await invoke(IPC.sharedClient.select, 'instance');
  for (const fn of [client.instances, client.account, client.cancelSignIn, client.openAccount, client.local]) {
    expect(fn).toHaveBeenCalledWith();
  }
  expect(client.select).toHaveBeenCalledExactlyOnceWith('instance');
  expect(send).not.toHaveBeenCalled();
  const failure = new Error('Unable to sign in');
  client.signIn.mockRejectedValueOnce(failure);
  await expect(invoke(IPC.sharedClient.signIn)).rejects.toBe(failure);
  expect(send).not.toHaveBeenCalled();
  await invoke(IPC.sharedClient.signIn);
  expect(send).toHaveBeenCalledExactlyOnceWith(IPC.projectAssets.changed, true);
  await invoke(IPC.sharedClient.signOut);
  client.signOut.mockRejectedValueOnce(failure);
  await expect(invoke(IPC.sharedClient.signOut)).rejects.toBe(failure);
  expect(send.mock.calls).toEqual(Array.from({ length: 3 }, () => [IPC.projectAssets.changed, true]));
  expect(() => errors.get(IPC.sharedClient.account)!(failure)).toThrow(failure);
});
