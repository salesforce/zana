import { getThreadProvider } from '../threads/thread-provider-catalog.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  getConversationThread,
  listConversationOpenBackgroundTaskItems,
  SERVER_PLACEMENT_HOST_ID,
  type ConversationThreadRow,
} from '@zana-ai/zcc-db';
import type { DynamicTool, ToolCallResponse } from '@zana-ai/zcc-domain/thread-runtime';
import type { ProductHttpContext } from '../../http/product-context.js';

const empty = z.strictObject({});
const cursor = z.strictObject({
  scope: z.string().length(24),
  createdAt: z.int().nonnegative(),
  id: z.string().min(1).max(256),
});
const page = z.strictObject({ limit: z.int().min(1).max(100).optional(), before: cursor.optional() });
const threadTarget = z.strictObject({ id: z.string().min(1).max(256).optional() });
const history = threadTarget.extend({
  before: z.strictObject({ scope: z.string().length(24), sequence: z.int().positive() }).optional(),
  limit: z.int().min(1).max(25).optional(),
});
const methods = {
  'threads.listRunning': {
    args: page,
    description: 'Visible threads starting, active or stopping. Follow next as before.',
  },
  'threads.children': {
    args: page,
    description: 'Visible direct children of this thread. Follow next as before.',
  },
  'threads.childSummary': {
    args: threadTarget.required(),
    description: 'Current status and title of one direct child.',
  },
  'threads.conversationOutline': {
    args: history,
    description: 'Recent turn boundaries for this thread or a direct child. No message text.',
  },
  'threads.output': {
    args: history.extend({ limit: z.int().min(1).max(5).optional() }),
    description:
      'Up to five completed assistant messages from this thread or a direct child. Inspect truncated on each message.',
  },
  'threads.backgroundTasks': {
    args: threadTarget,
    description: 'Open task IDs, types and status in this thread or an eligible child.',
  },
  'threads.sections': {
    args: empty,
    description: 'Summarize the latest 500 visible threads in this Project by provider.',
  },
  self: { args: empty, description: 'Return current project, thread and provider IDs.' },
  'projects.get': {
    args: empty,
    description: 'Current project ID and display name, without credentials or filesystem paths.',
  },
  'threads.list': {
    args: page,
    description: 'Visible unarchived project threads, newest first. Use next as before for more.',
  },
  'threads.search': {
    args: page.extend({ query: z.string().trim().min(1).max(160) }),
    description: 'Search titles of visible, unarchived project threads. Use next as before.',
  },
  'threads.get': {
    args: z.strictObject({ id: z.string().min(1).max(256) }),
    description: 'Read a visible, unarchived thread summary without messages.',
  },
  'threads.count': {
    args: empty,
    description: 'Count visible unarchived threads by status, up to 500 per request. Check truncated.',
  },
};
const request = z.strictObject({
  method: z.string().min(1).max(64),
  args: z.union([z.string().max(96), z.record(z.string(), z.unknown())]).optional(),
});
export const projectOverviewTool: DynamicTool = {
  name: 'project_overview',
  programNamespace: 'project',
  description:
    'Read scoped Zana project and thread metadata. Use {method:"help"} for the catalog or {method:"help",args:"threads.list"} for a schema.',
  inputSchema: z.toJSONSchema(request),
};
type Method = keyof typeof methods;
function help(key: string, allowText: boolean) {
  if (!key) return ['self', 'projects', 'threads'];
  const choices = Object.keys(methods).filter((m) => m !== 'threads.output' || allowText) as Method[];
  if (!allowText && key === 'threads.output') return [];
  if (!Object.hasOwn(methods, key)) return choices.filter((name) => name.startsWith(key + '.'));
  const { args, description } = methods[key as Method];
  const fields: Record<string, string> = {
    'threads.output': 'messages, hasMore, next',
    'threads.conversationOutline': 'turns, hasMore, next',
    'threads.backgroundTasks': 'jobs, truncated',
    'threads.sections': 'sections, truncated',
    'threads.childSummary': 'id, title, status, providerId, updatedAt',
    'threads.get': 'id, title, status, providerId, updatedAt',
    'threads.count': 'total, groups, truncated',
    self: 'threadId, projectId, providerId',
    'projects.get': 'id, name',
  };
  return {
    method: key,
    description,
    returns: fields[key] ?? 'threads, hasMore, next',
    inputSchema: z.toJSONSchema(args, { io: 'input' }),
  };
}
function run(ctx: ProductHttpContext, thread: ConversationThreadRow, input: unknown) {
  const req = request.parse(input);
  const owner = ctx.plugins?.getSettings?.(getThreadProvider(thread.providerId)?.pluginId ?? '');
  const allowText = owner?.values.allowThreadOutput === true;
  if (req.method === 'help') {
    if (req.args !== undefined && typeof req.args !== 'string') throw new Error();
    return help(req.args ?? '', allowText);
  }
  if (!Object.hasOwn(methods, req.method)) throw new Error();
  const method = req.method as Method;
  const arg = req.args ?? {};
  const scope = (extra: string) =>
    createHash('sha256')
      .update(JSON.stringify([thread.projectId, thread.id, thread.providerThreadId, method, extra]))
      .digest('hex')
      .slice(0, 24);
  if (
    method === 'threads.output' ||
    method === 'threads.conversationOutline' ||
    method === 'threads.backgroundTasks' ||
    method === 'threads.childSummary'
  ) {
    const args = methods[method].args.parse(arg);
    const target = getConversationThread(ctx.db, args.id ?? thread.id);
    if (
      !target ||
      target.projectId !== thread.projectId ||
      target.archivedAt !== null ||
      target.visibility !== 'visible' ||
      (target.id !== thread.id && target.parentThreadId !== thread.id)
    )
      throw Error();
    if (method === 'threads.childSummary') {
      if (target.parentThreadId !== thread.id) throw Error();
      return {
        id: target.id,
        status: target.status,
        title: target.title?.slice(0, 200),
        providerId: target.providerId,
        updatedAt: target.updatedAt,
      };
    }
    if (method === 'threads.backgroundTasks') {
      const items = listConversationOpenBackgroundTaskItems(ctx.db, target.id);
      return {
        jobs: items
          .slice(0, 50)
          .map((item) =>
            z
              .object({
                id: z.string().max(256),
                type: z.string().max(64),
                status: z.string().optional(),
                taskType: z.string().optional(),
              })
              .parse(item),
          ),
        truncated: items.length > 50,
      };
    }
    const text = method === 'threads.output';
    if (text && !allowText) throw Error();
    const { limit = text ? 3 : 20, before } = history.parse(arg);
    const tag = scope(target.id);
    if (before && before.scope !== tag) throw Error();
    const rows = ctx.db.sqlite
      .prepare(
        `WITH history AS (SELECT sequence,created_at AS at,type,
      CASE WHEN json_valid(payload) THEN coalesce(json_extract(payload,'$.event.item'),json_extract(payload,'$.item')) END AS item
      FROM thread_events WHERE thread_id=? AND sequence<? AND ${text ? "type='item/completed'" : "type IN ('turn/started','turn/completed')"})
      SELECT sequence,at,type ${text ? ",substr(json_extract(item,'$.text'),1,4097) AS answer" : ''} FROM history
      ${text ? "WHERE json_valid(item) AND json_extract(item,'$.type')='agentMessage' AND json_type(item,'$.text')='text'" : ''}
      ORDER BY sequence DESC LIMIT ?`,
      )
      .all(target.id, before?.sequence ?? Number.MAX_SAFE_INTEGER, limit + 1) as Array<{
      sequence: number;
      at: number;
      type: string;
      answer?: string;
    }>;
    const batch = rows.slice(0, limit);
    const hasMore = rows.length > limit;
    const next = hasMore ? { scope: tag, sequence: batch.at(-1)!.sequence } : null;
    if (!text) return { turns: batch, hasMore, next };
    return {
      messages: batch.map(({ sequence, at, answer = '' }) => ({
        sequence,
        at,
        text: Array.from(answer)
          .slice(0, 4096)
          .join('')
          .replace(/(?:Bearer\s+|sk-)[a-zA-Z0-9_.-]{8,}/gi, '[redacted]'),
        truncated: Array.from(answer).length > 4096,
      })),
      hasMore,
      next,
    };
  }
  if (method === 'threads.sections') {
    empty.parse(arg);
    const groups = ctx.db.sqlite
      .prepare(
        "SELECT provider_id AS providerId FROM threads WHERE project_id=? AND archived_at IS NULL AND visibility='visible' ORDER BY created_at DESC,id DESC LIMIT 501",
      )
      .all(thread.projectId) as { providerId: string }[];
    const sections = new Map<string, number>();
    for (const { providerId } of groups.slice(0, 500))
      sections.set(providerId, (sections.get(providerId) ?? 0) + 1);
    return {
      sections: [...sections].map(([providerId, count]) => ({ providerId, count })),
      truncated: groups.length > 500,
    };
  }
  const args: z.output<typeof page> & { id?: string; query?: string } = methods[method].args.parse(arg);
  if (method === 'self')
    return { threadId: thread.id, projectId: thread.projectId, providerId: thread.providerId };
  if (method === 'projects.get') {
    const project = ctx.toProjects().find((p) => p.id === thread.projectId);
    if (!project) throw new Error();
    return { id: project.id, name: project.name };
  }
  const id = 'id' in args ? args.id : undefined;
  const query = args.query?.toLowerCase() ?? '';
  const before = 'before' in args ? args.before : undefined;
  const tag = scope(query);
  if (before && before.scope !== tag) throw Error();
  const limit =
    method === 'threads.count' ? 500 : id ? 1 : (('limit' in args ? args.limit : undefined) ?? 25);
  // Keep project scope, visibility, pagination and the projection inside the bounded DB read.
  const rows = ctx.db.sqlite
    .prepare(
      `SELECT id,substr(title,1,200) AS title,provider_id AS providerId,
    status,created_at AS createdAt,updated_at AS updatedAt FROM threads
    WHERE project_id=? AND visibility='visible' AND archived_at IS NULL
    ${method === 'threads.children' ? 'AND parent_thread_id=?' : ''}
    ${method === 'threads.listRunning' ? "AND status IN ('active','starting','stopping')" : ''}
    ${id ? 'AND id=?' : ''} ${before ? 'AND (created_at,id)<(?,?)' : ''}
    ORDER BY created_at DESC,id DESC LIMIT ?`,
    )
    .all(
      thread.projectId,
      ...(method === 'threads.children' ? [thread.id] : []),
      ...(id ? [id] : []),
      ...(before ? [before.createdAt, before.id] : []),
      (query ? 500 : limit) + 1,
    ) as Array<{
    id: string;
    title: string | null;
    providerId: string;
    status: string;
    createdAt: number;
    updatedAt: number;
  }>;
  if (id) {
    if (!rows.length) throw new Error();
    return rows[0];
  }
  if (method === 'threads.count') {
    const groups: Record<string, number> = {};
    for (const row of rows.slice(0, limit)) groups[row.status] = (groups[row.status] ?? 0) + 1;
    return { total: Math.min(rows.length, limit), groups, truncated: rows.length > limit };
  }
  const scan = rows.slice(0, 500);
  const matches = query ? scan.filter((row) => row.title?.toLowerCase().includes(query)) : scan;
  const threads = matches.slice(0, limit);
  const last = matches.length > limit ? threads.at(-1) : scan.at(-1);
  const hasMore = matches.length > limit || rows.length > scan.length;
  return {
    threads,
    hasMore,
    next: hasMore && last ? { scope: tag, createdAt: last.createdAt, id: last.id } : null,
  };
}

export function callProjectOverview(
  ctx: ProductHttpContext,
  expected: ConversationThreadRow,
  input: unknown,
  signal: AbortSignal,
): ToolCallResponse {
  try {
    signal.throwIfAborted();
    const current = getConversationThread(ctx.db, expected.id);
    if (
      !current ||
      current.hostId !== SERVER_PLACEMENT_HOST_ID ||
      current.environmentId !== null ||
      current.archivedAt !== null ||
      current.projectId !== expected.projectId ||
      current.providerId !== expected.providerId ||
      current.providerThreadId !== expected.providerThreadId
    )
      throw new Error();
    return {
      success: true,
      contentItems: [{ type: 'inputText', text: JSON.stringify(run(ctx, current, input)) }],
    };
  } catch {
    return {
      success: false,
      contentItems: [
        {
          type: 'inputText',
          text: 'Unavailable project read. Use help to check the method and arguments.',
        },
      ],
    };
  }
}
