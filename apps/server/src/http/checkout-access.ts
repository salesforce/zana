import { createHash } from 'node:crypto';
import type { Project } from '@zana-ai/zcc-domain/product';
import type { HostInspectDirectoriesResult } from '@zana-ai/zcc-contracts/host-rpc';
import { getHost, getPrimaryHost, listExecutionHosts } from '@zana-ai/zcc-db';
import type { ProductHttpContext } from './product-context.js';

function digest(...values: unknown[]) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

export class CheckoutError extends Error {
  readonly status = 409;
  constructor(readonly code: string, message: string) { super(message); }
}

function enrollment(ctx: ProductHttpContext, hostId: string) {
  const host = getHost(ctx.db, hostId);
  if (!host || host.destroyedAt !== null || host.enrollmentCapability !== 'execution') {
    throw new CheckoutError('machine-unavailable', 'Choose an enrolled execution machine.');
  }
  return host.hostKeyHash;
}

export function visibleProjects(ctx: Pick<ProductHttpContext, 'db' | 'projects'>): Project[] {
  const projects = ctx.projects.list() as Project[];
  if (!projects.some(project => project.sources?.length)) return projects;
  const allowed = new Set(listExecutionHosts(ctx.db).filter(host => host.enrollmentCapability === 'execution').map(host => host.id));
  return projects.map(project => project.sources?.length
    ? { ...project, sources: project.sources.filter(source => allowed.has(source.hostId)) } : project);
}

export async function inspectCheckout(ctx: ProductHttpContext, project: Project, hostId: string, path: string) {
  const key = enrollment(ctx, hostId);
  ctx.hostHub.ensureHostSessionReady(hostId);
  const result = await ctx.hostHub.callHostOnlineRpc<HostInspectDirectoriesResult>({
    hostId, command: { type: 'host.inspect_directories', paths: [path], checkoutIdentity: true }, timeoutMs: 8000
  });
  const row = result.directories.find(item => item.requestedPath === path);
  if (row?.status !== 'ready' || !row.path || !row.checkout || enrollment(ctx, hostId) !== key) {
    throw new CheckoutError('checkout-unavailable', 'Check the folder and reconnect the execution machine.');
  }
  const primary = getPrimaryHost(ctx.db);
  const identity = (credential: string) => digest(project.id, project.hostId ?? primary?.id, project.path,
    hostId, credential, row.path, row.checkout!.fingerprint, row.checkout!.origin);
  const binding = identity(key);
  // The desktop daemon rotates its credential on every launch. Keep the
  // original local folder tied to its host record and filesystem identity.
  const folderBinding = primary?.id === hostId && (!project.hostId || project.hostId === hostId)
    ? identity('desktop:' + primary.createdAt) : binding;
  return { path: row.path, origin: row.checkout.origin, binding, folderBinding };
}

export async function inspectRegistration(ctx: ProductHttpContext, project: Project, primary: string, hostId: string, path: string) {
  if (project.quickAgent || project.remote) throw new CheckoutError('unsupported-project', 'Choose a named Project without an SSH binding.');
  const owner = project.hostId ?? primary;
  const originalKey = enrollment(ctx, owner);
  const targetKey = enrollment(ctx, hostId);
  const [original, target] = await Promise.all([
    inspectCheckout(ctx, project, owner, project.path), inspectCheckout(ctx, project, hostId, path)
  ]);
  const current = ctx.toProjects().find(item => item.id === project.id);
  if (original.path !== project.path || current?.path !== project.path || current.hostId !== project.hostId ||
      getPrimaryHost(ctx.db)?.id !== primary || enrollment(ctx, owner) !== originalKey || enrollment(ctx, hostId) !== targetKey) {
    throw new CheckoutError('checkout-changed', 'The Project or machine changed. Refresh and try again.');
  }
  const matched = owner === hostId || (original.origin !== null && original.origin === target.origin);
  return {
    path: target.path, binding: target.binding,
    review: matched ? undefined : {
      original: original.origin, candidate: target.origin, path: target.path,
      token: digest('checkout-review', original.binding, target.binding, path)
    }
  };
}

/** Recheck against the selected machine, even if the metadata owner is offline. */
export async function verifyCheckout(ctx: ProductHttpContext, projectId: string, hostId: string, expectedSource?: string | null, environmentId?: string) {
  const project = ctx.toProjects().find(item => item.id === projectId);
  if (!project) throw new CheckoutError('unknown-project', 'The Project is unavailable.');
  if (environmentId) {
    // Keep the integrity pins server-only. Reusing a machine name or path cannot renew a grant.
    const pin = ctx.db.sqlite.prepare(`SELECT project_source_id, folder_binding, path, status FROM environments
      WHERE id = ? AND project_id = ? AND host_id = ?`).get(environmentId, projectId, hostId) as
      { project_source_id: string | null; folder_binding: string | null; path: string | null; status: string } | undefined;
    if (!pin || pin.status === 'destroyed' || pin.status === 'destroying' || pin.status === 'retiring') {
      throw new CheckoutError('environment-unavailable', 'Choose an active environment belonging to this Project and machine.');
    }
    if (pin.project_source_id && expectedSource !== undefined && expectedSource !== pin.project_source_id) {
      throw new CheckoutError('checkout-changed', 'The environment belongs to another checkout.');
    }
    expectedSource = pin.project_source_id ?? expectedSource;
    if (pin.project_source_id && !project.sources?.some(row => row.hostId === hostId && row.id === pin.project_source_id)) {
      throw new CheckoutError('checkout-changed', 'The checkout used by this environment was removed.');
    }
    if (pin.folder_binding) {
      if (!pin.path || pin.status !== 'ready' ||
          (await inspectCheckout(ctx, project, hostId, pin.path)).folderBinding !== pin.folder_binding) {
        throw new CheckoutError('folder-changed', 'The working folder changed. Choose a verified environment.');
      }
    }
  }
  if (project.remote || project.quickAgent || hostId === (project.hostId ?? getPrimaryHost(ctx.db)?.id)) {
    if (expectedSource) throw new CheckoutError('checkout-changed', 'This Thread belongs to an earlier checkout. Start a new Thread.');
    return;
  }
  const source = project.sources?.find(item => item.hostId === hostId);
  // File operations inspect the current location. A persisted Thread must
  // additionally match the exact registration that authorized its creation.
  if (expectedSource !== undefined && expectedSource !== source?.id) {
    throw new CheckoutError('checkout-changed', 'This Thread belongs to an earlier checkout. Start a new Thread.');
  }
  if (!source?.binding) {
    throw new CheckoutError('checkout-unverified', 'Register this checkout again in Project settings before using it.');
  }
  const actual = await inspectCheckout(ctx, project, hostId, source.path);
  const fresh = ctx.toProjects().find(item => item.id === projectId);
  const current = fresh?.sources?.find(item => item.hostId === hostId);
  if (source.path !== actual.path) throw new CheckoutError('checkout-unavailable', 'The checkout points elsewhere. Verify the folder.');
  if (actual.binding !== source.binding || current?.id !== source.id || current.binding !== source.binding ||
      current.path !== source.path || fresh?.path !== project.path || fresh?.hostId !== project.hostId) {
    throw new CheckoutError('checkout-changed', 'The checkout or machine changed. Review the registration again.');
  }
}
