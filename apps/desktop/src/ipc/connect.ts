import { IPC } from '@zana-ai/zcc-desktop-contract';
import type { SharedClient } from '../window/shared-client.js';
import type { IpcCtx } from './ctx.js';
import { registerProjectAssets } from './project-assets.js';

interface ConnectIpcDependencies {
  store: { listProjects(): ReadonlyArray<{ id: string; name: string }> };
  windows: { get(id: number): { projectId?: string | null } | undefined };
  terminals: { getSession(id: string): { projectId: string } | null | undefined };
  serverUrl(): string;
  fetch: typeof fetch;
  send(channel: string, ...args: unknown[]): void;
}

export function registerConnectIpc(
  handle: IpcCtx['safeHandleFromWindow'],
  client: SharedClient,
  deps: ConnectIpcDependencies
) {
  const refreshProjectAssets = (accountChanged = false) => deps.send(IPC.projectAssets.changed, accountChanged);
  registerProjectAssets(handle, client, {
    project: id => deps.store.listProjects().find(project => project.id === id),
    scope: id => deps.windows.get(id)?.projectId,
    threadProject: async id => {
      const session = deps.terminals.getSession(id);
      if (session) return session.projectId;
      const response = await deps.fetch(new URL(`api/v1/threads/${encodeURIComponent(id)}`, deps.serverUrl()), {
        redirect: 'error',
        signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) {
        await response.body?.cancel();
        return undefined;
      }
      const { thread } = await response.json() as { thread?: { id: string; projectId: string } };
      return thread?.id === id ? thread.projectId : undefined;
    },
    serverUrl: deps.serverUrl,
    changed: refreshProjectAssets
  });
  const rethrow = (error: unknown): never => { throw error; };
  handle(IPC.sharedClient.list, () => client.instances(), rethrow);
  handle(IPC.sharedClient.account, () => client.account(), rethrow);
  handle(IPC.sharedClient.signIn, async () => {
    await client.signIn();
    refreshProjectAssets(true);
  }, rethrow);
  handle(IPC.sharedClient.cancelSignIn, () => client.cancelSignIn(), rethrow);
  handle(IPC.sharedClient.openAccount, () => client.openAccount(), rethrow);
  handle<[id: unknown], void>(IPC.sharedClient.select, (_window, id) => client.select(id), rethrow);
  handle(IPC.sharedClient.local, () => client.local(), rethrow);
  handle(IPC.sharedClient.signOut, async () => {
    try {
      await client.signOut();
    } finally {
      refreshProjectAssets(true);
    }
  }, rethrow);
}
