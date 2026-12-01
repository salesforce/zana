import { expect, it, vi } from 'vitest';
import type { ProductHttpContext } from '../../http/product-context.js';
import { unmanagedPathOnHost } from './host-unmanaged-path.js';

it('uses the target machine to resolve both the checkout and its managed data directory', async () => {
  const rpc = vi.fn(async ({ hostId, command }) => {
    expect(hostId).toBe('remote');
    if (command.type === 'project.clone_default_path') return { path: '/linked/data/checkouts/zcc' };
    const requestedPath = command.paths[0];
    const path = requestedPath === '/registered/project' ? '/volume/data/worktrees/env/repo' : '/volume/data';
    return { directories: [{ requestedPath, status: 'ready', path }] };
  });
  const ctx = { dataDir: '/server', hostHub: { callHostOnlineRpc: rpc } } as unknown as ProductHttpContext;
  expect(await unmanagedPathOnHost(ctx, 'remote', 'primary', '/registered/project')).toEqual({
    path: '/volume/data/worktrees/env/repo', managedDataDirs: ['/linked/data', '/volume/data']
  });
  expect(rpc).toHaveBeenCalledTimes(3);
});

it('leaves missing or inaccessible paths to host provisioning and scopes ordinary paths to their execution host', async () => {
  const rpc = vi.fn(async () => ({ directories: [{ requestedPath: '/missing', status: 'missing', path: null }] }));
  const ctx = { dataDir: '/server', hostHub: { callHostOnlineRpc: rpc } } as unknown as ProductHttpContext;
  expect(await unmanagedPathOnHost(ctx, 'remote', 'primary', '/missing')).toEqual({ path: '/missing', managedDataDirs: [] });
  expect(rpc).toHaveBeenCalledTimes(1);
});
