import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  getConversationThread,
  SERVER_PLACEMENT_HOST_ID,
  updateConversationThreadTitle,
  type ConversationThreadRow,
} from '@zana-ai/zcc-db';
import type { DynamicTool, ToolCallResponse } from '@zana-ai/zcc-domain/thread-runtime';
import type { ProductHttpContext } from '../../http/product-context.js';
import { capturePluginToolApprovalIdentity, PLUGIN_APPROVAL_TTL_MS } from '../../http/plugin-approval-proof.js';
import { remoteInteractionSurface } from '../threads/interaction-surface.js';
import { getThreadProvider } from '../threads/thread-provider-catalog.js';

const request = z.strictObject({
  operationId: z.uuid(),
  title: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[^\x00-\x1f\x7f]+$/)
    .transform((s) => s.replace(/\s+/g, ' ')),
});
export const renameAction: DynamicTool = {
  name: 'thread_rename',
  description:
    'Ask the owner to rename this thread. Use a fresh UUID operationId for a new request and reuse it only to check a lost reply.',
  alwaysListed: true,
  inputSchema: z.toJSONSchema(request, { io: 'input' }),
};
export const answer = (data: unknown, success = true): ToolCallResponse => ({
  success,
  contentItems: [{ type: 'inputText', text: JSON.stringify(data) }],
});
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
export type ActionScope = {
  ctx: ProductHttpContext;
  thread: ConversationThreadRow;
  signal: AbortSignal;
  pluginId: string;
  current: () => boolean;
};
type Result = { id?: string; revision?: string };
export async function approvedAction(
  scope: ActionScope,
  spec: {
    operationId: string;
    action: string;
    target: string;
    targetLabel: string;
    subject: string;
    details?: string[];
    input: Record<string, unknown>;
    revision: () => unknown;
    apply: () => Result | Promise<Result>;
    atomic?: boolean;
  },
) {
  const { ctx, thread, signal, pluginId, current } = scope;
  const db = ctx.db.sqlite;
  const id = spec.operationId;
  const fingerprint = hash([
    thread.projectId,
    thread.providerThreadId,
    spec.action,
    spec.target,
    spec.input,
  ]);
  const valid = () => {
    const t = getConversationThread(ctx.db, thread.id);
    return (
      !signal.aborted &&
      current() &&
      t?.hostId === SERVER_PLACEMENT_HOST_ID &&
      !t.environmentId &&
      t.visibility === 'visible' &&
      t.archivedAt === null &&
      t.projectId === thread.projectId &&
      t.providerThreadId === thread.providerThreadId &&
      t.providerId === thread.providerId &&
      getThreadProvider(t.providerId)?.pluginId === pluginId &&
      !remoteInteractionSurface(ctx.db, t.id)
    );
  };
  const fail = (status: string) => answer({ operationId: id, status }, false);
  if (!valid()) return fail('unavailable');
  const old = db
    .prepare(
      'SELECT fingerprint,status,result FROM server_action_receipts WHERE thread_id=? AND operation_id=?',
    )
    .get(thread.id, id) as { fingerprint: string; status: string; result: string } | undefined;
  if (old) {
    if (old.fingerprint !== fingerprint) return fail('conflict');
    return old.status === 'completed'
      ? answer({ operationId: id, status: old.status, ...JSON.parse(old.result) })
      : fail(old.status === 'denied' ? 'denied' : 'unconfirmed');
  }
  if (
    db.prepare('SELECT 1 FROM server_action_receipts WHERE thread_id=? LIMIT 1 OFFSET 2047').get(thread.id)
  ) {
    // Only settled commands can age out. Keep uncertain effects and the
    // receipts used for delegation recovery. A forgotten ID must go through
    // a new desktop approval, never an automatic retry.
    const removed = db.prepare(`
      DELETE FROM server_action_receipts WHERE thread_id = ? AND operation_id IN (
        SELECT operation_id FROM server_action_receipts
        WHERE thread_id = ? AND action = 'project_command'
          AND status IN ('completed', 'denied') AND updated_at < ?
        ORDER BY updated_at, operation_id LIMIT 128
      )`).run(thread.id, thread.id, Date.now() - PLUGIN_APPROVAL_TTL_MS);
    if (!removed.changes) return fail('receipt-limit');
  }
  const revision = hash([spec.input, spec.revision()]);
  const invocationId = randomUUID();
  const binding = {
    threadId: thread.id,
    invocationId,
    action: spec.action,
    target: spec.target,
    targetLabel: spec.targetLabel,
    subject: spec.subject,
    revision,
  };
  const identity = capturePluginToolApprovalIdentity(ctx, thread.id);
  if (!identity || !ctx.verifyPluginApproval || !ctx.requestPluginToolApproval) return fail('unavailable');
  db.prepare(
    "INSERT INTO server_action_receipts(thread_id,operation_id,action,fingerprint,status,updated_at) VALUES (?,?,?,?,'pending',?)",
  ).run(thread.id, id, spec.action, fingerprint, Date.now());
  const set = (status: string, result: Result = {}) =>
    db
      .prepare(
        'UPDATE server_action_receipts SET status=?,result=?,updated_at=? WHERE thread_id=? AND operation_id=?',
      )
      .run(status, JSON.stringify(result), Date.now(), thread.id, id);
  let started = false;
  try {
    const approval = await ctx.requestPluginToolApproval({
      pluginId,
      projectId: thread.projectId,
      identity,
      serverPlacement: true,
      request: {
        threadId: thread.id,
        invocationId,
        binding,
        title: 'Approve ' + spec.action + '?',
        summary: spec.subject,
        details: spec.details,
        timeoutMs: 120000,
      },
    });
    const policy = await ctx.plugins?.decideToolPolicy({
      invocationId,
      threadId: thread.id,
      surface: 'modern',
      projectId: thread.projectId,
      providerId: thread.providerId,
      toolName: spec.action,
      input: spec.input,
    });
    if (
      !approval.approved ||
      approval.expiresAt <= Date.now() ||
      !policy ||
      policy.action === 'deny' ||
      !valid() ||
      hash([spec.input, spec.revision()]) !== revision ||
      !ctx.verifyPluginApproval(approval.token, pluginId, binding)
    ) {
      set('denied');
      return fail('denied');
    }
    set('approved');
    started = true;
    const finish = (result: Result) => {
      set('completed', result);
      return answer({ operationId: id, status: 'completed', ...result });
    };
    if (spec.atomic)
      return ctx.db.transaction(() => {
        if (!valid() || hash([spec.input, spec.revision()]) !== revision) throw Error();
        const result = spec.apply();
        if (result instanceof Promise) throw Error();
        return finish(result);
      });
    return finish(await spec.apply());
  } catch {
    const status = started ? 'unconfirmed' : 'denied';
    set(status);
    return fail(status);
  }
}
export async function renameThread(scope: ActionScope, input: unknown) {
  const parsed = request.safeParse(input);
  if (!parsed.success) return answer({ status: 'invalid' }, false);
  const { ctx, thread } = scope;
  const { operationId, title } = parsed.data;
  let updated: ConversationThreadRow | null = null;
  const result = await approvedAction(scope, {
    operationId,
    action: renameAction.name,
    target: thread.id,
    targetLabel: thread.title?.trim().slice(0, 160) || thread.id,
    subject: title,
    input: parsed.data,
    revision: () => getConversationThread(ctx.db, thread.id)?.title,
    atomic: true,
    apply: () => {
      updated = updateConversationThreadTitle(ctx.db, thread.id, title);
      if (!updated) throw Error();
      return { id: updated.id };
    },
  });
  if (updated) {
    ctx.threadTitleNamer?.reserve(thread.id);
    const { conversationThreadView } = await import('../threads/conversation-create.js');
    ctx.hub.emit('threads:updated', conversationThreadView(ctx, updated));
  }
  return result;
}
