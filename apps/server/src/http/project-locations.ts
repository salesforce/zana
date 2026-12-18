import { z } from 'zod';
import { createEnvironment, findProjectEnvironmentByHostPath, getEnvironment, getPrimaryHost } from '@zana-ai/zcc-db';
import { projectSources } from '@zana-ai/zcc-domain/project';
import { resolveUnmanagedAttach } from '../services/threads/host-unmanaged-path.js';
import { threadPathApi } from '../services/threads/thread-path-confine.js';
import { inspectCheckout } from './checkout-access.js';
import { isSafeRelPath } from './library-via-host.js';
import type { ProductHttpContext } from './product-context.js';
import { isDeniedProjectRelPath, projectFileRoot, ProjectFsError, verifyFileCheckout } from './project-fs-via-host.js';
import { resolveProjectHost } from './project-host.js';

const relativePath = z.string().min(1).max(1024).refine(value =>
  !/[\\\x00-\x1f\x7f]/.test(value) && isSafeRelPath(value) && !value.split('/').some(part => part.toLowerCase() === '.git'));
const identifier = z.string().min(1).max(128).refine(value => value.trim() === value && !/[\x00-\x1f]/.test(value));

export function projectRelativePath(root: string, value: unknown) {
  const path = relativePath.safeParse(value);
  if (!path.success) throw new ProjectFsError(400, 'invalid-path', 'Choose a relative path inside the checkout.');
  return threadPathApi(root).join(root, path.data);
}

function selector(query: URLSearchParams, key: string) {
  const values = query.getAll(key);
  if (!values.length) return;
  if (values.length !== 1 || !identifier.safeParse(values[0]).success) {
    throw new ProjectFsError(400, 'invalid-scope', 'Specify one valid ' + key);
  }
  return values[0];
}

/** Reads without a selector follow Explorer. An environment selects its own host. */
export function projectLocation(ctx: ProductHttpContext, projectId: string, query: URLSearchParams) {
  const project = ctx.toProjects().find(row => row.id === projectId);
  if (!project) throw new ProjectFsError(404, 'unknown-project', 'Project is not registered');
  for (const key of ['host', 'environment', 'sourceId', 'projectSourceId', 'folder', 'machine', 'rootPath']) {
    if (query.has(key)) throw new ProjectFsError(400, 'invalid-scope', 'Use hostId or environmentId to select a checkout.');
  }
  const environmentId = selector(query, 'environmentId');
  const requestedHost = selector(query, 'hostId');
  const environment = environmentId ? getEnvironment(ctx.db, environmentId) : undefined;
  if (environmentId && (!environment || environment.projectId !== projectId ||
      (requestedHost && requestedHost !== environment.hostId))) {
    throw new ProjectFsError(409, 'environment-unavailable', 'Choose an environment on this Project and machine.');
  }
  const hostId = resolveProjectHost(ctx, requestedHost ?? environment?.hostId ?? project.hostId);
  const scope = { projectId, hostId, ...(environmentId ? { environmentId } : {}) };
  const { root } = projectFileRoot(ctx, scope);
  const source = projectSources(project, project.hostId ?? getPrimaryHost(ctx.db)?.id).find(row => row.hostId === hostId);
  if (!source) throw new ProjectFsError(409, 'source-unavailable', 'Choose a registered checkout.');
  return { scope, location: { ...scope, root, sourceId: source.id },
    workspaceProvisionType: environment?.workspaceProvisionType ?? 'unmanaged' as const };
}

const folder = z.strictObject({ hostId: identifier, folder: relativePath });

export async function attachProjectFolder(ctx: ProductHttpContext, projectId: string, input: unknown) {
  const parsed = folder.safeParse(input);
  if (!parsed.success || isDeniedProjectRelPath(parsed.data.folder)) {
    throw new ProjectFsError(400, 'invalid-folder', 'Specify a machine and a relative working folder.');
  }
  const { hostId } = parsed.data;
  const project = ctx.toProjects().find(item => item.id === projectId);
  if (!project || project.quickAgent || project.remote) {
    throw new ProjectFsError(409, 'unsupported-project', 'Choose a named Project without an SSH binding.');
  }
  const primary = getPrimaryHost(ctx.db)?.id;
  const scope = { projectId, hostId };
  const { root } = projectFileRoot(ctx, scope);
  const sourceId = project.sources?.find(row => row.hostId === hostId)?.id;
  await verifyFileCheckout(ctx, scope, sourceId ?? null);
  const requestedPath = projectRelativePath(root, parsed.data.folder);
  const { path, refusal } = await resolveUnmanagedAttach(ctx, {
    projectId, hostId, primaryHostId: primary, requestedPath, checksOutBranch: false
  });
  if (refusal || path !== requestedPath) throw new ProjectFsError(409, 'folder-unavailable', 'Choose an existing, non-symlinked folder inside this checkout.');
  const checked = await inspectCheckout(ctx, project, hostId, path);
  await verifyFileCheckout(ctx, scope, sourceId ?? null);
  if (checked.path !== path || projectFileRoot(ctx, scope).root !== root) {
    throw new ProjectFsError(409, 'folder-changed', 'The selected path changed.');
  }
  const existing = findProjectEnvironmentByHostPath(ctx.db, projectId, hostId, path);
  if (existing) {
    await verifyFileCheckout(ctx, { ...scope, environmentId: existing.id }, sourceId ?? null);
    if (existing.status !== 'ready' || existing.managed || existing.path !== path || existing.workspaceProvisionType !== 'unmanaged') {
      throw new ProjectFsError(409, 'folder-busy', 'Choose a ready working folder.');
    }
    const pinned = ctx.db.sqlite.prepare('SELECT 1 FROM environments WHERE id = ? AND folder_binding IS NOT NULL').get(existing.id);
    if (pinned) return existing;
  }
  const { count } = ctx.db.sqlite.prepare('SELECT COUNT(*) AS count FROM environments WHERE project_id = ? AND host_id = ? AND folder_binding IS NOT NULL AND status != ?')
    .get(projectId, hostId, 'destroyed') as { count: number };
  if (count >= 64) throw new ProjectFsError(409, 'folder-limit', 'Working folder limit reached on this machine.');
  if (existing) {
    // An older unmanaged environment may predate explicit folder attachment.
    const result = ctx.db.sqlite.prepare(`UPDATE environments SET project_source_id = ?, folder_binding = ?, updated_at = ?
      WHERE id = ? AND status = 'ready' AND path = ? AND folder_binding IS NULL`)
      .run(sourceId ?? null, checked.folderBinding, Date.now(), existing.id, path);
    if (!result.changes) throw new ProjectFsError(409, 'folder-changed', 'The selected folder changed. Try again.');
    return existing;
  }
  return createEnvironment(ctx.db, { projectId, hostId, path, status: 'ready', workspaceProvisionType: 'unmanaged',
    projectSourceId: sourceId, folderBinding: checked.folderBinding });
}
