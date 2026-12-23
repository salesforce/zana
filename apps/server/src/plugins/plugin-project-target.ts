import { posix, win32 } from 'node:path';
import type { HostInspectDirectoriesResult } from '@zana-ai/zcc-contracts/host-rpc';
import { getHost, getPrimaryHost } from '@zana-ai/zcc-db';
import { projectSources, resolveRemoteStartPath } from '@zana-ai/zcc-domain/project';
import type { ProductHttpContext } from '../http/product-context.js';

type Context = Pick<ProductHttpContext, 'toProjects' | 'db' | 'config' | 'hostHub'>;

const unavailable = () => new Error('The project root is unavailable. Register an absolute checkout path on this machine.');

function absolutePath(value: unknown): string {
  // The execution machine can have different path semantics from the server.
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f-\u009f]/u.test(value) ||
      !(posix.isAbsolute(value) || (win32.isAbsolute(value) && win32.parse(value).root.length > 1))) {
    throw unavailable();
  }
  return value;
}

/** Resolve only registered sources. An omitted host never means "any online machine". */
function registeredCheckout(ctx: Context, projectId: string, requestedHostId?: string) {
  const project = ctx.toProjects().find(row => row.id === projectId);
  if (!project) throw new Error('unrecognized projectId');
  const primary = getPrimaryHost(ctx.db)?.id;
  const hostId = requestedHostId === undefined ? project.hostId ?? (project.remote ? undefined : primary) : requestedHostId;
  if (typeof hostId !== 'string' || !hostId || hostId.trim() !== hostId || /[\u0000-\u001f\u007f-\u009f]/u.test(hostId)) {
    throw new Error('Choose a registered execution machine for this Project.');
  }
  const host = getHost(ctx.db, hostId);
  if (!host || host.destroyedAt !== null || host.enrollmentCapability !== 'execution') {
    throw new Error('The execution machine is not registered.');
  }
  if (project.remote) {
    if (host.isPrimary || project.hostId !== hostId) throw new Error('The SSH Project is not bound to this machine.');
    const remoteDefaultPath = ctx.config.getConfig().remoteDefaultPath;
    const target = resolveRemoteStartPath({ project, hosts: [host], remoteDefaultPath, remoteToolProxy: false });
    // A login directory is not a checkout grant. Require a configured path.
    if (target.source === 'home') throw unavailable();
    // Start-path resolution trims input. Don't let a malformed higher-priority
    // registration silently switch this grant to a broader default directory.
    const path = absolutePath(project.remote.remotePath || host.defaultWorkspacePath || remoteDefaultPath);
    if (path !== target.path) throw unavailable();
    return { hostId, path, source: 'ssh:' + target.source };
  }
  const sources = projectSources(project, primary).filter(source => source.hostId === hostId);
  if (sources.length !== 1) throw new Error('The Project needs one registered checkout on this machine.');
  const source = sources[0]!;
  return { hostId, path: absolutePath(source.path), source: source.id };
}

/** The selected daemon resolves symlinks and checks directory access in its own filesystem. */
export async function resolvePluginProjectTarget(ctx: Context, projectId: string, requestedHostId?: string) {
  const route = registeredCheckout(ctx, projectId, requestedHostId);
  const hostId = ctx.hostHub.resolveHostId(route.hostId);
  if (hostId !== route.hostId) throw unavailable();
  const { directories } = await ctx.hostHub.callHostOnlineRpc<HostInspectDirectoriesResult>({
    hostId, timeoutMs: 10_000, command: { type: 'host.inspect_directories', paths: [route.path] }
  });
  const [directory] = directories;
  if (directories.length !== 1 || directory?.requestedPath !== route.path || directory.status !== 'ready') throw unavailable();
  // Registration or the machine default may have changed during the remote probe.
  const current = registeredCheckout(ctx, projectId, requestedHostId);
  if (current.hostId !== hostId || current.path !== route.path || current.source !== route.source) throw unavailable();
  return { hostId, projectRoot: absolutePath(directory.path) };
}
