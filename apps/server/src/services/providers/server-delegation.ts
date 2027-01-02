import { getThreadProvider } from '../threads/thread-provider-catalog.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  getConversationThread,
  SERVER_PLACEMENT_HOST_ID,
  type ConversationThreadRow,
} from '@zana-ai/zcc-db';
import type { DynamicTool } from '@zana-ai/zcc-domain/thread-runtime';
import type { ProductHttpContext } from '../../http/product-context.js';
import { appendPluginMessageOnce } from '../../http/plugin-message-delivery.js';
import { approvedAction, answer, type ActionScope } from './server-actions.js';
const request = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('start'),
    operationId: z.uuid(),
    purpose: z.string().trim().min(1).max(90),
    prompt: z.string().trim().min(1).max(800),
    model: z.string().regex(/^[a-z]+\/[\w.@-]{1,164}$/),
  }),
  z.strictObject({ action: z.literal('stop'), operationId: z.uuid(), id: z.uuid() }),
]);
export const delegateTool: DynamicTool = {
  name: 'delegate_work',
  alwaysListed: true,
  description:
    'Request one visible read-only child in this Project, or stop a specific child. Use the current provider and a listed model. Never resubmit an uncertain start. Check threads.children first.',
  inputSchema: z.toJSONSchema(request),
};
export function isDelegate(ctx: ProductHttpContext, id: string) {
  return !!ctx.db.sqlite.prepare('SELECT 1 FROM server_delegations WHERE child_id=?').get(id);
}
export const childReads = new Set([
  'library_list',
  'schedule_list',
  'schedule_runs',
  'inbox_search',
  'project_overview',
  'skill_read',
]);
function budget(scope: ActionScope) {
  const setting = scope.ctx.plugins?.getSettings?.(scope.pluginId)?.values.delegatedStartsPerHour;
  return typeof setting === 'number' && Number.isInteger(setting) && setting >= 0 && setting <= 100
    ? setting
    : 4;
}
function capacity(scope: ActionScope) {
  const { ctx, thread } = scope;
  const db = ctx.db.sqlite;
  const limit = budget(scope);
  if (!limit) return 'Delegation is disabled in the provider settings.';
  if (
    db
      .prepare('SELECT 1 FROM server_delegations WHERE parent_id=? AND created_at>=? LIMIT 1 OFFSET ?')
      .get(thread.id, Date.now() - 3600000, limit - 1)
  )
    return 'Hourly child budget reached. Wait for a previous start to leave the one-hour window.';
  const active = db
    .prepare(
      `SELECT 1 FROM server_delegations d LEFT JOIN threads t ON t.id=d.child_id
  WHERE d.parent_id=? AND (t.status IN ('active','starting','stopping') OR (t.id IS NULL AND d.created_at>?)) LIMIT 1 OFFSET 1`,
    )
    .get(thread.id, Date.now() - 120000);
  return active ? 'Two children are already active. Wait for one to finish or stop it explicitly.' : null;
}
function reserve(scope: ActionScope, id: string, op: string) {
  const { ctx, thread } = scope;
  ctx.db.transaction(() => {
    const reason = capacity(scope);
    if (reason) throw Error(reason);
    ctx.db.sqlite
      .prepare('INSERT INTO server_delegations(child_id,parent_id,operation_id,created_at) VALUES(?,?,?,?)')
      .run(id, thread.id, op, Date.now());
  });
}
export async function delegate(scope: ActionScope, raw: unknown) {
  const { thread, ctx } = scope;
  const parsed = request.safeParse(raw);
  if (!parsed.success || thread.parentThreadId || isDelegate(ctx, thread.id))
    return answer({ status: 'unavailable' }, false);
  const input = parsed.data;
  if (input.action === 'stop') {
    const child = () => getConversationThread(ctx.db, input.id);
    const eligible = () => {
      const t = child();
      return t &&
        t.parentThreadId === thread.id &&
        t.projectId === thread.projectId &&
        t.providerId === thread.providerId &&
        t.visibility === 'visible' &&
        !t.archivedAt &&
        isDelegate(ctx, t.id)
        ? t
        : undefined;
    };
    if (!eligible()) return answer({ status: 'unavailable' }, false);
    const { stopConversation } = await import('../threads/conversation-lifecycle.js');
    return approvedAction(scope, {
      operationId: input.operationId,
      action: delegateTool.name,
      input,
      target: input.id,
      targetLabel: eligible()!.title || input.id,
      subject: 'Stop this child only',
      revision: () => eligible()?.updatedAt,
      apply: async () => {
        if (!eligible()) throw Error();
        await stopConversation(ctx, input.id);
        return { id: input.id };
      },
    });
  }
  // A receipt lookup must work at capacity. It never creates another child.
  const prior = ctx.db.sqlite
    .prepare('SELECT 1 FROM server_action_receipts WHERE thread_id=? AND operation_id=?')
    .get(thread.id, input.operationId);
  if (!prior) {
    const reason = capacity(scope);
    if (reason) return answer({ status: 'capacity', reason }, false);
  }
  const { createConversationFromRequest } = await import('../threads/conversation-create.js');
  if (/[\x00-\x1f\x7f]/.test(input.purpose + input.prompt))
    return answer({ status: 'use a single-line prompt' }, false);
  return approvedAction(scope, {
    operationId: input.operationId,
    action: delegateTool.name,
    input,
    target: thread.id,
    targetLabel: input.purpose,
    subject: 'Start one visible child with read-only Project tools',
    details: [
      thread.providerId + ' · ' + input.model,
      'Up to four model steps per child. This parent can start ' +
        budget(scope) +
        ' children per rolling hour. Usage can incur charges.',
      ...(input.prompt.match(/.{1,200}/gu) ?? []),
    ],
    revision: () => [getConversationThread(ctx.db, thread.id)?.parentThreadId, budget(scope), input],
    apply: async () => {
      const id = randomUUID();
      reserve(scope, id, input.operationId);
      try {
        await createConversationFromRequest(ctx, {
          id,
          projectId: thread.projectId,
          parentThreadId: thread.id,
          providerId: thread.providerId,
          model: input.model,
          input: [input.prompt],
          title: input.purpose,
          permissionMode: 'accept-edits',
          visibility: 'visible',
          origin: 'agent',
        });
      } catch {
        // A lost acknowledgment can leave a real child. Never create a second one.
        const created = getConversationThread(ctx.db, id);
        if (!created || created.parentThreadId !== thread.id || created.projectId !== thread.projectId)
          throw Error();
      }
      return { id };
    },
  });
}

export function reportChild(
  ctx: ProductHttpContext,
  child: ConversationThreadRow,
  pluginId: string,
  status: string,
) {
  if (!child.parentThreadId || child.hostId !== SERVER_PLACEMENT_HOST_ID || child.visibility !== 'visible')
    return;
  const parent = getConversationThread(ctx.db, child.parentThreadId);
  if (
    !parent ||
    parent.archivedAt !== null ||
    parent.projectId !== child.projectId ||
    parent.providerId !== child.providerId ||
    parent.visibility !== 'visible'
  )
    return;
  const payload = {
    type: 'system/plugin/message',
    threadId: parent.id,
    scope: { kind: 'thread' },
    pluginId,
    text: 'Delegated thread ' + child.id + ' finished with status ' + status + '.',
  };
  const event = ctx.db.transaction(() => {
    const changed = ctx.db.sqlite
      .prepare('UPDATE server_delegations SET reported=1 WHERE parent_id=? AND child_id=? AND reported=0')
      .run(parent.id, child.id);
    if (!changed.changes) return;
    return appendPluginMessageOnce(ctx.db, payload, 'child:' + child.id);
  });
  if (event)
    ctx.hub.emit('threads:event', {
      threadId: parent.id,
      sequence: event.sequence,
      kind: 'thread.event',
      type: payload.type,
      payload,
    });
}

// Recover only from the authenticated parent/child relation and a committed
// terminal event. No model request or tool is ever replayed by this scan.
export async function reconcileDelegations(ctx: ProductHttpContext) {
  let after = '';
  for (;;) {
    const rows = ctx.db.sqlite
      .prepare(
        `SELECT d.child_id AS id,d.operation_id AS op,d.parent_id AS parent,
   (SELECT json_extract(e.payload,'$.status') FROM thread_events e WHERE e.thread_id=d.child_id AND e.type='turn/completed' AND json_valid(e.payload) ORDER BY e.sequence LIMIT 1) AS status
   FROM server_delegations d JOIN threads t ON t.id=d.child_id AND t.parent_thread_id=d.parent_id
   JOIN threads p ON p.id=d.parent_id AND p.provider_id=t.provider_id AND p.project_id=t.project_id
   JOIN server_action_receipts r ON r.thread_id=d.parent_id AND r.operation_id=d.operation_id
   WHERE d.child_id>? AND (d.reported=0 OR r.status IN ('approved','unconfirmed'))
    AND r.action='delegate_work' AND r.status IN ('approved','unconfirmed','completed')
    AND t.host_id=? AND p.host_id=? AND t.visibility='visible' AND p.visibility='visible'
    AND t.archived_at IS NULL AND p.archived_at IS NULL ORDER BY d.child_id LIMIT 32`,
      )
      .all(after, SERVER_PLACEMENT_HOST_ID, SERVER_PLACEMENT_HOST_ID) as {
      id: string;
      parent: string;
      op: string;
      status?: string;
    }[];
    for (const row of rows) {
      const child = getConversationThread(ctx.db, row.id);
      if (!child) continue;
      const owner = getThreadProvider(child.providerId);
      if (!owner || owner.placement !== 'server') continue;
      ctx.db.sqlite
        .prepare(
          "UPDATE server_action_receipts SET status='completed',result=?,updated_at=? WHERE thread_id=? AND operation_id=? AND status IN ('approved','unconfirmed')",
        )
        .run(JSON.stringify({ id: child.id }), Date.now(), row.parent, row.op);
      if (row.status && ['completed', 'failed', 'interrupted'].includes(row.status))
        reportChild(ctx, child, owner.pluginId, row.status);
      else if (child.status === 'error') reportChild(ctx, child, owner.pluginId, 'failed');
    }
    if (rows.length < 32) return;
    after = rows.at(-1)!.id;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
