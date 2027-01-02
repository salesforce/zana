import { posix, win32 } from 'node:path';
import { z } from 'zod';
import {
  getConversationThread,
  getHost,
  getPrimaryHost,
  SERVER_PLACEMENT_HOST_ID,
  type ConversationThreadRow,
} from '@zana-ai/zcc-db';
import type { DynamicTool, ToolCallResponse } from '@zana-ai/zcc-domain/thread-runtime';
import {
  HostListPathsResultSchema,
  isProtectedHarnessRoot,
  HostReadProjectTextResultSchema,
  ProjectTextRelativePathSchema,
  ProjectTextRangeSchema,
} from '@zana-ai/zcc-contracts/host-rpc';
import type { ProductHttpContext } from '../../http/product-context.js';

const name = 'project_files_list';
const args = z.strictObject({
  query: z
    .string()
    .trim()
    .min(1)
    .max(96)
    .regex(/^[^\\:\x00-\x1f]+$/u)
    .optional(),
  limit: z.int().min(1).max(60).default(30),
});
const tool: DynamicTool = {
  name,
  description:
    'Find file and directory names in this project’s registered checkout. Returns relative paths only. Optional query is a search term. Hidden and sensitive names are omitted.',
  inputSchema: z.toJSONSchema(args, { io: 'input' }) as DynamicTool['inputSchema'],
};
const readName = 'project_file_read';
const readArgs = z.strictObject({
  path: ProjectTextRelativePathSchema,
  range: ProjectTextRangeSchema.optional(),
});
const readTool: DynamicTool = {
  name: readName,
  description:
    'Read UTF-8 text (32 KiB inline). For files up to 2 MiB request range {offset:0,maxBytes:32768}, then send nextOffset as offset with the returned revision. Offsets are UTF-8 bytes. A page with complete false is partial. Read only on this project’s connected owner. Use a project-relative path. Hidden, sensitive, generated, binary and linked files are unavailable.',
  inputSchema: z.toJSONSchema(readArgs, { io: 'input' }) as DynamicTool['inputSchema'],
};

function textRoot(root: string) {
  return (
    posix.isAbsolute(root) &&
    posix.resolve(root) === root &&
    !root.includes('\\') &&
    !isProtectedHarnessRoot(root)
  );
}

const denied = (): ToolCallResponse => ({
  success: false,
  contentItems: [{ type: 'inputText', text: 'Project file access unavailable.' }],
});

// Match the fixed checkout owner. An additional source cannot take over an offline owner's project.
export function binding(ctx: ProductHttpContext, expected: ConversationThreadRow) {
  const thread = getConversationThread(ctx.db, expected.id);
  if (
    !thread ||
    thread.hostId !== SERVER_PLACEMENT_HOST_ID ||
    thread.environmentId !== null ||
    thread.archivedAt !== null ||
    thread.projectId !== expected.projectId ||
    thread.providerId !== expected.providerId ||
    thread.providerThreadId !== expected.providerThreadId ||
    thread.hostId !== expected.hostId ||
    expected.environmentId !== null
  )
    return;
  const project = ctx.toProjects().find((row) => row.id === thread.projectId);
  const primary = getPrimaryHost(ctx.db);
  if (!primary || !project || project.quickAgent) return;
  const hostId = project.hostId ?? (project.remote ? undefined : primary.id);
  const root = project.remote ? project.remote.remotePath : project.path;
  if (!hostId || !root || root.includes('\0')) return;
  const host = getHost(ctx.db, hostId);
  if (
    !host ||
    host.destroyedAt !== null ||
    host.enrollmentCapability !== 'execution' ||
    ctx.hostHub.resolveHostId(hostId) !== hostId
  )
    return;
  const paths = posix.isAbsolute(root) ? posix : win32;
  if (
    !paths.isAbsolute(root) ||
    paths.resolve(root) === paths.parse(root).root ||
    root.split(/[\\/]/).some((part) => part === '..' || part === '.') ||
    (host.homeDir && paths.relative(paths.resolve(root), host.homeDir) === '')
  )
    return;
  return { hostId, root };
}

export function serverMachineTools(
  ctx: ProductHttpContext,
  thread: ConversationThreadRow,
  allowProjectText = false,
): DynamicTool[] {
  try {
    const scope = binding(ctx, thread);
    if (!scope) return [];
    return allowProjectText && textRoot(scope.root) ? [tool, readTool] : [tool];
  } catch {
    return [];
  }
}

function visible(path: string) {
  return (
    path.length <= 1024 &&
    !/[\\:\x00-\x1f]/u.test(path) &&
    path
      .split('/')
      .every(
        (part) =>
          part.length > 0 &&
          !part.startsWith('.') &&
          !/^(?:node_modules|dist|build|vendor)$/i.test(part) &&
          !/(?:secret|credential|password|private[-_]?key|access[-_]?token|api[-_]?key|^id_(?:rsa|ed25519)|\.(?:pem|key|p12|pfx|jks|kdbx|keystore|env)$)/i.test(
            part,
          ),
      )
  );
}

export async function callServerMachineTool(
  ctx: ProductHttpContext,
  thread: ConversationThreadRow,
  toolName: string,
  input: unknown,
  signal: AbortSignal,
  allowProjectText = false,
): Promise<ToolCallResponse> {
  if (toolName === readName) {
    if (!allowProjectText || signal.aborted) return denied();
    const parsed = readArgs.safeParse(input);
    if (!parsed.success) return denied();
    try {
      const scope = binding(ctx, thread);
      if (!scope || !textRoot(scope.root)) return denied();
      const session = ctx.hostHub.getSession(scope.hostId);
      if (!session) return denied();
      const path = parsed.data.path;
      const result = HostReadProjectTextResultSchema.parse(
        await ctx.hostHub.callHostOnlineRpc({
          hostId: scope.hostId,
          timeoutMs: 5000,
          command: {
            type: 'host.read_project_text',
            root: scope.root,
            relPath: path,
            ...(parsed.data.range && { range: parsed.data.range }),
          },
        }),
      );
      if (parsed.data.range) {
        const r = result.range;
        if (
          !r ||
          r.offset !== parsed.data.range.offset ||
          r.bytes !== Buffer.byteLength(result.content) ||
          r.bytes > (parsed.data.range.maxBytes ?? 32768) ||
          (parsed.data.range.revision && parsed.data.range.revision !== r.revision) ||
          r.offset + r.bytes > r.totalBytes ||
          r.complete !== (r.offset === 0 && r.bytes === r.totalBytes) ||
          r.nextOffset !== (r.offset + r.bytes === r.totalBytes ? null : r.offset + r.bytes)
        )
          return denied();
      }
      const fresh = binding(ctx, thread);
      if (
        signal.aborted ||
        fresh?.hostId !== scope.hostId ||
        fresh.root !== scope.root ||
        ctx.hostHub.getSession(scope.hostId) !== session
      )
        return denied();
      return {
        success: true,
        contentItems: [{ type: 'inputText', text: JSON.stringify({ path, ...result }) }],
      };
    } catch {
      return denied();
    }
  }
  const parsed = args.safeParse(input);
  if (
    signal.aborted ||
    toolName !== name ||
    !parsed.success ||
    (parsed.data.query && !visible(parsed.data.query))
  )
    return denied();
  try {
    const scope = binding(ctx, thread);
    if (!scope) return denied();
    const { query, limit } = parsed.data;
    const result = HostListPathsResultSchema.parse(
      await ctx.hostHub.callHostOnlineRpc({
        hostId: scope.hostId,
        timeoutMs: 5000,
        command: {
          type: 'host.list_paths',
          path: scope.root,
          limit,
          includeDirectories: true,
          includeFiles: true,
          ...(query ? { query } : {}),
        },
      }),
    );
    const fresh = binding(ctx, thread);
    if (signal.aborted || fresh?.hostId !== scope.hostId || fresh.root !== scope.root) return denied();
    const paths = result.paths
      .slice(0, limit)
      .filter((row) => visible(row.path))
      .map(({ path, kind }) => ({ path, kind }));
    return {
      success: true,
      contentItems: [
        {
          type: 'inputText',
          text: JSON.stringify({ paths, truncated: result.truncated || result.paths.length > limit }),
        },
      ],
    };
  } catch {
    return denied();
  }
}
