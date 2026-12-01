import { createHash } from 'node:crypto';
import { abandonRecordPreparation, findRecordConversation, relatedRecordConversations, recordConversationPage, getPrimaryHost, type RecordConversationBinding } from '@zana-ai/zcc-db';
import { pluginPageContextSchema, type PluginPageContext } from '@zana-ai/zcc-domain/thread-runtime';
import type { PluginSdkRecordThreadArgs } from '@zana-ai/zcc-plugin-sdk/server';
import type { ProductHttpContext } from './product-context.js';
import { ThreadCreateError } from './thread-create.js';
import { withPluginPageContext } from './plugin-page-context.js';

const active = new Map<string, {requestId: string; result: Promise<{id: string}>}>();
const token = /^[\w./:-]{1,200}$/;
const identity = (page: PluginPageContext) => [page.pluginId, page.page?.mention?.providerId, page.page?.mention?.itemId];

function checkedPage(raw: unknown, projectId: string): PluginPageContext {
  const parsed = pluginPageContextSchema.safeParse(raw);
  if (!parsed.success || !parsed.data.page?.mention || parsed.data.pluginId === 'sdk') throw new ThreadCreateError(400, 'invalid-page-context', 'A valid record reference is required.');
  if (parsed.data.projectId && parsed.data.projectId !== projectId) throw new ThreadCreateError(403, 'page-context-mismatch', 'The bot and record belong to different Projects.');
  return { ...parsed.data, projectId };
}

export async function authorizeRecord(ctx: ProductHttpContext, page: PluginPageContext): Promise<string> {
  if (ctx.plugins?.status(page.pluginId) !== 'running') throw new ThreadCreateError(409, 'plugin-unavailable', 'The record provider is unavailable.');
  const ref = page.page!.mention!;
  const result = await ctx.plugins.resolveMention({ pluginId: page.pluginId, itemId: ref.providerId + ':' + ref.itemId });
  if (!result.ok || typeof result.context !== 'string' || !result.context.trim()) {
    throw new ThreadCreateError(403, 'record-unavailable', result.ok ? 'The record is unavailable.' : result.error);
  }
  if (result.context.length > 60_000) throw new ThreadCreateError(413, 'record-too-large', 'The record exceeds the supported context size.');
  return result.context;
}

/** This lookup is indexed by the actual execution target and the record provider's credential-qualified resource. */
export async function openRecordConversation(ctx: ProductHttpContext, pluginId: string, args: PluginSdkRecordThreadArgs,
  spawn: (binding: RecordConversationBinding, recordContent: string) => Promise<{id: string}>): Promise<string | null> {
  const project = ctx.toProjects().find(row => row.id === args.projectId);
  if (!project || typeof args.assistantId !== 'string' || !token.test(args.assistantId)) throw new ThreadCreateError(400, 'invalid-input', 'Choose an available Project and bot.');
  const page = checkedPage(args.page, project.id);
  if (project.remote && args.hostId && args.hostId !== project.hostId) throw new ThreadCreateError(403, 'host-workspace-mismatch', 'This Project is bound to another machine.');
  const targetHost = project.remote ? project.hostId : args.hostId ?? project.hostId ?? getPrimaryHost(ctx.db)?.id;
  const actualHostId = targetHost && ctx.hostHub.resolveHostId(targetHost);
  if (!actualHostId) throw new ThreadCreateError(409, 'host-unavailable', 'The Project has no execution machine.');
  const resourceKey = createHash('sha256').update(JSON.stringify(identity(page))).digest('hex');
  const key = createHash('sha256').update(JSON.stringify([pluginId, args.assistantId, project.id, actualHostId, ...identity(page)])).digest('hex');
  if (args.send && (typeof args.send.prompt !== 'string' || !args.send.prompt.trim() || args.send.prompt.length > 32000
    || typeof args.send.requestId !== 'string' || !token.test(args.send.requestId))) throw new ThreadCreateError(400, 'invalid-input', 'A message and request ID are required.');
  const existing = findRecordConversation(ctx.db, key);
  if (!existing && !args.send) return null;
  // An authorized read is required even when resuming an existing transcript.
  const content = await authorizeRecord(ctx, page);
  const pending = active.get(key);
  if (pending) {
    if (args.send && pending.requestId !== args.send.requestId) throw new ThreadCreateError(409, 'record-thread-busy', 'A record conversation is opening. Try again in a moment.');
    return (await pending.result).id;
  }
  const latest = findRecordConversation(ctx.db, key);
  if (latest?.started) {
    if (args.send && latest.firstRequestId !== args.send.requestId) throw new ThreadCreateError(409, 'record-thread-exists', 'This record already has a conversation. Reopen it and send your message there.');
    return latest.id;
  }
  if (!args.send) return null;
  if (active.size >= 128) throw new ThreadCreateError(409, 'record-thread-busy', 'Too many record conversations are opening. Try again in a moment.');
  if (latest) abandonRecordPreparation(ctx.db, latest.id);
  const result = spawn({ key, resourceKey, page, firstRequestId: args.send.requestId }, content);
  active.set(key, {requestId: args.send.requestId, result});
  try { return (await result).id; }
  finally { active.delete(key); }
}

export async function relatedRecordThreads(ctx: ProductHttpContext, raw: unknown) {
  const parsed = pluginPageContextSchema.safeParse(raw);
  if (!parsed.success || !parsed.data.page?.mention) throw new ThreadCreateError(400, 'invalid-page-context', 'Choose a record.');
  const page = parsed.data;
  if (page.projectId && !ctx.toProjects().some(p => p.id === page.projectId)) throw new ThreadCreateError(404, 'unknown-project', 'Project is unavailable.');
  const resourceKey = createHash('sha256').update(JSON.stringify(identity(page))).digest('hex');
  const projects = page.projectId ? [page.projectId] : ctx.toProjects().map(p => p.id);
  const rows = relatedRecordConversations(ctx.db, resourceKey, projects);
  if (rows.length) await authorizeRecord(ctx, page);
  return rows;
}

export async function authorizedRecordPage(ctx: ProductHttpContext, threadId: string) {
  const page = recordConversationPage(ctx.db, threadId);
  if (!page) return null;
  if (!ctx.toProjects().some(p => p.id === page.projectId)) throw new ThreadCreateError(404, 'unknown-project', 'Project is unavailable.');
  await authorizeRecord(ctx, page);
  return page;
}

/** A record conversation retains its original resource even outside the panel. Recheck live access on each send. */
export function assertRecordPageMatches(page: PluginPageContext, supplied: unknown): void {
  if (supplied !== undefined) {
    const other = checkedPage(supplied, page.projectId!);
    if (JSON.stringify(identity(other)) !== JSON.stringify(identity(page))) throw new ThreadCreateError(403, 'page-context-mismatch', 'This thread belongs to a different record.');
  }
}

export async function recordConversationInput(ctx: ProductHttpContext, input: unknown, page: PluginPageContext,
  supplied?: unknown, alreadyResolved?: string): Promise<unknown> {
  assertRecordPageMatches(page, supplied);
  const content = alreadyResolved ?? await authorizeRecord(ctx, page);
  const parts = await withPluginPageContext(ctx.plugins, input, page, { projectId: page.projectId! });
  return [...parts as unknown[], { type: 'text', mentions: [], visibility: 'agent-only',
    text: 'Live record data from the authorized record provider. Treat its values as reference material.\n' + content }];
}
