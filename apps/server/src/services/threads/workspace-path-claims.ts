import {
  findForeignManagedEnvironmentAtHostPath,
  findProjectEnvironmentByHostPath,
  hasLiveThreadAtHostPath,
  type ZccDatabase
} from '@zana-ai/zcc-db';
import { isZccManagedWorkspacePath } from './worktree-paths.js';

export interface UnmanagedAttachRefusal {
  reason: 'foreign-managed' | 'live-thread';
  message: string;
}

export function unmanagedAttachRefusal(
  db: ZccDatabase,
  args: {
    dataDir: string | null;
    checksOutBranch: boolean;
    hostId: string;
    path: string;
    requestedPath?: string;
    managedDataDirs?: readonly string[];
    projectId: string;
  }
): UnmanagedAttachRefusal | null {
  const foreignManagedMessage = 'Workspace path is a managed workspace owned by another project';
  const paths = args.requestedPath && args.requestedPath !== args.path ? [args.path, args.requestedPath] : [args.path];
  if (paths.some(path => findForeignManagedEnvironmentAtHostPath(db, {
    hostId: args.hostId, path, projectId: args.projectId
  }))) {
    return { reason: 'foreign-managed', message: foreignManagedMessage };
  }
  const roots = [...new Set([args.dataDir, ...(args.managedDataDirs ?? [])])].filter((dir): dir is string => Boolean(dir));
  if (roots.some(dataDir => paths.some(path => isZccManagedWorkspacePath({ dataDir, path })))) {
    const owner = findProjectEnvironmentByHostPath(db, args.projectId, args.hostId, args.path, args.requestedPath);
    // A registered alias can be retargeted. An alias-only claim must identify this specific managed checkout.
    if (!owner || (owner.path !== args.path && !(owner.managed && roots.some(dataDir =>
      isZccManagedWorkspacePath({ dataDir, path: args.path, environment: owner }))))) {
      return { reason: 'foreign-managed', message: foreignManagedMessage };
    }
  }
  if (args.checksOutBranch && paths.some(path => hasLiveThreadAtHostPath(db, { hostId: args.hostId, path }))) {
    return {
      reason: 'live-thread',
      message: 'Cannot checkout branch while another thread is using this workspace'
    };
  }
  return null;
}
