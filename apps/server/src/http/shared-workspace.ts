import { createHash } from 'node:crypto';
import { z } from 'zod';
import { getPrimaryHost } from '@zana-ai/zcc-db';
import type { HostListDirResult, HostReadPathResult, HostFileMetadataResult } from '@zana-ai/zcc-contracts/host-rpc';
import type { ProductHttpContext } from './product-context.js';
import { threadPathApi } from '../services/threads/thread-path-confine.js';

const maxBytes = 4 * 1024 * 1024;
const safeName = (name: string) => name.length > 0 && name.length <= 255 && !name.startsWith('.') &&
  !/[\\/:\x00-\x1f\x7f]/u.test(name) && !/[ .]$/u.test(name) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(name);
const sourceId = z.string().regex(/^[a-f0-9]{64}$/);
const folder = z.string().refine(safeName);
const path = z.string().max(1024).refine(value => value === '' || value.split('/').every(safeName));
const query = z.discriminatedUnion('action', [
  z.object({ action: z.literal('projects') }).strict(),
  z.object({ action: z.literal('folders'), sourceId }).strict(),
  z.object({ action: z.enum(['list', 'read']), sourceId, folder, path }).strict(),
]);

export async function readSharedWorkspace(ctx: ProductHttpContext, input: unknown) {
  const parsed = query.safeParse(input);
  if (!parsed.success) throw new WorkspaceReadError(400, 'invalid_workspace_request');
  const args = parsed.data;
  const primary = getPrimaryHost(ctx.db)?.id;
  const sources = ctx.toProjects().flatMap(project => {
    // Older SSH projects have no enrolled daemon bound to their remote checkout.
    const hostId = project.hostId ?? (project.remote ? undefined : primary);
    const root = project.remote ? project.remote.remotePath : project.path;
    if (!hostId || project.quickAgent || !root || !threadPathApi(root).isAbsolute(root)) return [];
    const id = createHash('sha256').update(JSON.stringify([ctx.productInstanceId, project.id, project.createdAt, hostId, root])).digest('hex');
    return [{ id, name: project.name, hostId, root }];
  });
  if (args.action === 'projects') return { projects: sources.slice(0, 500).map(({ id, name }) => ({ id, name })) };
  const source = sources.find(item => item.id === args.sourceId);
  if (!source) throw new WorkspaceReadError(404, 'workspace_unavailable');
  const { hostId, root } = source;
  const paths = threadPathApi(root);
  if (args.action !== 'folders' && args.folder.length + (args.path ? args.path.length + 1 : 0) > 1024) {
    throw new WorkspaceReadError(400, 'invalid_workspace_request');
  }
  try {
    if (args.action === 'folders' || args.action === 'list') {
      // Resolve a shared folder against the registered checkout on the execution machine.
      const relPath = args.action === 'folders' ? '' : [args.folder, args.path].filter(Boolean).join('/');
      const boundaryPath = args.action === 'list' ? paths.join(root, args.folder) : undefined;
      const { entries } = await ctx.hostHub.callHostOnlineRpc<HostListDirResult>({
        hostId, command: { type: 'host.list_dir', root, boundaryPath, relPath },
      });
      const allowed = entries.filter(entry => safeName(entry.name) && (args.action !== 'folders' || entry.kind === 'dir'));
      return { entries: allowed.map(({ kind, name }) => ({ kind, name })) };
    }
    if (!args.path) throw new WorkspaceReadError(400, 'file_path_required');
    const boundaryPath = paths.join(root, args.folder);
    const target = { path: paths.join(boundaryPath, args.path), rootPath: root, boundaryPath };
    const info = await ctx.hostHub.callHostOnlineRpc<HostFileMetadataResult>({ hostId, command: { type: 'host.file_metadata', ...target } });
    if (info.sizeBytes > maxBytes) throw new WorkspaceReadError(413, 'workspace_file_too_large');
    const file = await ctx.hostHub.callHostOnlineRpc<HostReadPathResult>({ hostId, command: { type: 'host.read_path', ...target } });
    if (file.sizeBytes > maxBytes) throw new WorkspaceReadError(413, 'workspace_file_too_large');
    return { contentBase64: Buffer.from(file.content, file.contentEncoding).toString('base64') };
  } catch (error) {
    if (error instanceof WorkspaceReadError) throw error;
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (code === 'too_large') throw new WorkspaceReadError(413, 'workspace_file_too_large');
    if (code === 'invalid_path' || code === 'path_not_found') throw new WorkspaceReadError(404, 'workspace_unavailable');
    throw new WorkspaceReadError(503, 'workspace_host_unavailable');
  }
}

export class WorkspaceReadError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
