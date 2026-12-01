import { realpath } from 'node:fs/promises';
import type { HostInspectDirectoriesResult } from '@zana-ai/zcc-contracts/host-rpc';
import { MANAGED_WORKTREE_DIR_NAME, PERSONAL_WORKSPACE_DIR_NAME } from '@zana-ai/zcc-domain';
import type { ProductHttpContext } from '../../http/product-context.js';
import { unmanagedAttachRefusal } from './workspace-path-claims.js';
import { HOST_DATA_DIR_PROBE_SLUG, hostDataDirFromCloneDefaultPath } from './worktree-paths.js';

async function realDirectory(ctx: ProductHttpContext, hostId: string, path: string) {
  const result = await ctx.hostHub.callHostOnlineRpc<HostInspectDirectoriesResult>({
    hostId, command: { type: 'host.inspect_directories', paths: [path] }
  });
  const directory = result.directories.find(row => row.requestedPath === path);
  return directory?.status === 'ready' ? directory.path ?? path : path;
}

/** Resolve ownership checks and the database key on the machine which provisions the checkout. */
export async function unmanagedPathOnHost(
  ctx: ProductHttpContext, hostId: string, primaryHostId: string | undefined, requestedPath: string,
): Promise<{ path: string; managedDataDirs: string[] }> {
  if (hostId === primaryHostId) {
    // Preserve host provisioning errors for missing or inaccessible paths.
    const [path, managedDataDir] = await Promise.all([
      realpath(requestedPath).catch(() => requestedPath),
      ctx.dataDir ? realpath(ctx.dataDir).catch(() => ctx.dataDir) : null
    ]);
    return { path, managedDataDirs: managedDataDir ? [managedDataDir] : [] };
  }
  const path = await realDirectory(ctx, hostId, requestedPath);
  const components = (path + '/' + requestedPath).toLowerCase().split(/[/\\]/);
  if (!components.includes(MANAGED_WORKTREE_DIR_NAME) && !components.includes(PERSONAL_WORKSPACE_DIR_NAME))
    return { path, managedDataDirs: [] };
  const cloneDefault = await ctx.hostHub.callHostOnlineRpc<{ path: string }>({
    hostId, command: { type: 'project.clone_default_path', projectSlug: HOST_DATA_DIR_PROBE_SLUG }
  });
  const configuredDir = hostDataDirFromCloneDefaultPath(cloneDefault.path);
  return { path, managedDataDirs: [configuredDir, await realDirectory(ctx, hostId, configuredDir)] };
}

export async function resolveUnmanagedAttach(ctx: ProductHttpContext, input: {
  hostId: string; primaryHostId?: string; projectId: string; requestedPath: string; checksOutBranch: boolean;
}) {
  const { path, managedDataDirs } = await unmanagedPathOnHost(ctx, input.hostId, input.primaryHostId, input.requestedPath);
  return {
    path,
    refusal: unmanagedAttachRefusal(ctx.db, { ...input, path, dataDir: input.hostId === input.primaryHostId ? ctx.dataDir : null, managedDataDirs })
  };
}
