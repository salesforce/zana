import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import {
  getConversationThread, getEnvironment, getHost, listConversationThreadEventsWindow, listPendingInteractionsByThread
} from '@zana-ai/zcc-db';
import { encodeClientTurnRequestIdNumber, userQuestionPendingInteractionResolutionSchema } from '@zana-ai/zcc-domain/thread-runtime';
import { toPendingInteraction } from '../services/interactions/pending-interaction-serialization.js';
import { appendClientTurnRequested } from '../services/threads/client-turn-requested.js';
import { readLastThreadExecution } from '../services/threads/thread-last-execution.js';
import { readJsonBody, sendJson } from './json.js';
import type { ProductHttpContext } from './product-context.js';

const turnId = z.string().regex(/^[a-zA-Z0-9_.:@-]{1,200}$/);
const liveRequest = z.strictObject({
  binding: z.strictObject({ projectId: z.string().min(1).max(128), hostId: z.uuid(), providerId: z.string().min(1).max(128),
    checkout: z.string().startsWith('/').max(4096).nullable() }),
  command: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('pending') }),
    z.strictObject({ kind: z.literal('steer'), turnId, requestId: z.uuid(), text: z.string().trim().min(1).max(8192) }),
    z.strictObject({ kind: z.literal('resolve'), turnId, interactionId: z.string().min(1).max(128), resolution: z.union([
      z.strictObject({ decision: z.literal('deny') }),
      z.strictObject({ decision: z.literal('allow_once'), grantedPermissions: z.null() }),
      userQuestionPendingInteractionResolutionSchema.refine(value => Object.keys(value.answers).length <= 4 && JSON.stringify(value).length <= 16384)
    ]) })
  ])
});

const boundary = z.object({ type: z.enum(['turn/started', 'turn/completed']), threadId: z.string(),
  scope: z.object({ kind: z.literal('turn'), turnId }), parentToolCallId: z.string().nullish(), providerThreadId: z.string().nullable() });
const boundaryPayload = z.union([boundary, z.object({ event: boundary }).transform(row => row.event)]);

function currentTurn(ctx: ProductHttpContext, threadId: string, providerThreadId: string) {
  const events = listConversationThreadEventsWindow(ctx.db, threadId, { type: ['turn/started', 'turn/completed', 'turn.completed'], limit: 32 });
  let active: string | undefined;
  for (const row of events) {
    if (row.type === 'turn.completed') { active = undefined; continue; }
    const event = boundaryPayload.parse(row.payload);
    if (event.type !== row.type || event.threadId !== threadId) return;
    if (event.type === 'turn/started') {
      if (!event.parentToolCallId) active = event.providerThreadId === providerThreadId ? event.scope.turnId : undefined;
    } else if (event.scope.turnId === active) active = undefined;
  }
  return active;
}

function previewCommand(command: string, cwd: string | null) {
  if (!cwd || !/^\/[\w ./@+-]{0,511}$/.test(cwd) || command.length > 512) return;
  const body = /^(?:\/bin\/)?(?:ba|z)?sh -lc '([^']+)'$/.exec(command)?.[1] ?? command;
  if (!/^(?:pwd|ls|git (?:status|diff|log|show)|(?:pnpm|npm|yarn) (?:test|build|lint|run (?:test|build|lint))|cargo (?:check|test|build)|go test|pytest)(?: [\w./@+-]{1,64})*$/.test(body)) return;
  if (/(?:secret|token|password|credential|api[-_]?key|\.env\b|[\w-]{32,})/i.test(body)) return;
  return { command, cwd };
}

function inspect(ctx: ProductHttpContext, threadId: string, binding: z.infer<typeof liveRequest>['binding']) {
  const thread = getConversationThread(ctx.db, threadId);
  if (!thread || thread.status !== 'active' || thread.archivedAt !== null || thread.originPluginId !== 'sdk'
    || thread.originKind !== null || thread.parentThreadId !== null || !thread.environmentId || !thread.providerThreadId
    || thread.projectId !== binding.projectId || thread.hostId !== binding.hostId || thread.providerId !== binding.providerId) return;
  const host = getHost(ctx.db, thread.hostId);
  const project = ctx.toProjects().find(row => row.id === thread.projectId);
  const env = getEnvironment(ctx.db, thread.environmentId);
  if (!host || host.isPrimary || host.destroyedAt !== null || host.enrollmentCapability !== 'execution'
    || !ctx.hostHub.connectedHostIds().includes(host.id) || !project?.path || project.hostId !== host.id || project.remote || project.quickAgent
    || !env?.path || env.projectId !== project.id || env.hostId !== host.id || env.status !== 'ready') return;
  if (binding.checkout === null ? !env.isWorktree || env.workspaceProvisionType !== 'managed-worktree' || env.path === project.path
    : env.workspaceProvisionType !== 'unmanaged' || env.path !== binding.checkout || project.path !== binding.checkout) return;
  const current = currentTurn(ctx, threadId, thread.providerThreadId);
  if (!current) return;
  const rows = listPendingInteractionsByThread(ctx.db, { threadId, statuses: ['pending', 'resolving'], limit: 17 });
  if (rows.length > 16) return;
  const interactions = [];
  for (const row of rows) {
    if (row.originKind !== 'provider' || row.status !== 'pending' || row.turnId !== current || row.providerId !== thread.providerId
      || row.providerThreadId !== thread.providerThreadId || !row.providerRequestId || row.resolution !== null
      || (row.expiresAt !== null && row.expiresAt <= Date.now())) continue;
    const { payload } = toPendingInteraction(row);
    if (payload.kind === 'user_question') interactions.push({ id: row.id, payload });
    if (payload.kind === 'approval') {
      const subject = payload.subject;
      const preview = subject.kind === 'command' && subject.cwd === env.path && subject.sessionGrant === null
        ? previewCommand(subject.command, subject.cwd) : undefined;
      const availableDecisions = payload.availableDecisions.filter(choice => choice === 'deny' || (choice === 'allow_once' && preview));
      interactions.push({ id: row.id, payload: { kind: payload.kind, subject: { kind: subject.kind, ...preview }, availableDecisions } });
    }
  }
  return { environmentId: env.id, turnId: current, interactions, blocked: rows.length > 0 };
}

export async function liveControl(ctx: ProductHttpContext, threadId: string, body: unknown) {
  const { binding, command } = liveRequest.parse(body);
  const state = inspect(ctx, threadId, binding);
  if (!state) throw new Error('No bound live turn');
  const { turnId, interactions } = state;
  if (command.kind === 'pending') return { turnId, interactions };
  if (command.turnId !== turnId) throw new Error('Stale turn');
  if (command.kind === 'resolve') {
    const { interactionId, resolution } = command;
    const payload = interactions.find(row => row.id === interactionId)?.payload;
    if ('decision' in resolution ? payload?.kind !== 'approval' || !payload.availableDecisions.includes(resolution.decision)
      : payload?.kind !== 'user_question') throw new Error('Interaction not available');
    const result = await ctx.pendingInteractions.resolvePendingInteraction({ threadId, interactionId, resolution });
    if (result.id !== interactionId || result.threadId !== threadId || result.status !== 'resolved') throw new Error('Unconfirmed resolution');
    return { ok: true, interactionId };
  }
  if (state.blocked) throw new Error('Thread waiting for input');
  const execution = readLastThreadExecution(ctx, threadId);
  const clientRequestId = encodeClientTurnRequestIdNumber({ value: createHash('sha256').update(command.requestId).digest().readUIntBE(0, 6) });
  const accepted = await ctx.hostHub.callHostOnlineRpc<{ threadId: string; accepted: boolean }>({ hostId: binding.hostId,
    command: { type: 'turn.submit', threadId, environmentId: state.environmentId, mode: 'steer-strict', expectedTurnId: turnId,
      clientRequestId, input: [{ type: 'text', text: command.text, mentions: [] }] } });
  if (accepted.threadId !== threadId || accepted.accepted !== true) throw new Error('Unconfirmed steer');
  appendClientTurnRequested(ctx, { threadId, prompt: [command.text], kind: 'steer', expectedTurnId: turnId, clientRequestId,
    model: execution.model ?? undefined, reasoningLevel: execution.reasoningLevel ?? undefined, serviceTier: execution.serviceTier,
    acpMode: execution.acpMode ?? undefined, permissionMode: execution.permissionMode ?? undefined });
  return { ok: true, turnId, requestId: command.requestId };
}

export function localController(request: IncomingMessage, path: string) {
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress ?? '') && request.url === path
    && !Object.keys(request.headers).some(key => /^(?:origin$|authorization$|forwarded$|x-forwarded-|sec-fetch-site$|x-zcc-)/i.test(key));
}

const leaseKey = z.string().regex(/^[a-f0-9]{64}$/).transform(key => createHash('sha256').update(key).digest('hex'));
export const executionLease = z.strictObject({ key: leaseKey, expiresAt: z.number().int().refine(value => value > Date.now() && value <= Date.now() + 60_000) })
  .transform(({ key, expiresAt }) => ({ keyHash: key, expiresAt }));
export const leaseOwner = z.strictObject({ key: leaseKey, threadId: z.uuid() }).transform(({ key, threadId }) => ({ threadId, keyHash: key }));

export async function handleThreadLiveControl(request: IncomingMessage, response: ServerResponse, ctx: ProductHttpContext, path: string, method: string) {
  const match = /^\/api\/v1\/threads\/([\da-f-]{36})\/(live-control|execution-lease)$/i.exec(path);
  const capabilities = path === '/api/v1/execution-leases' && method === 'GET';
  if (!capabilities && (!match || method !== 'POST')) return false;
  if (!localController(request, path)) {
    sendJson(response, 403, { error: 'local-controller-required' });
    return true;
  }
  try {
    if (capabilities) {
      sendJson(response, 200, { version: 1, maxSeconds: 60 });
      return true;
    }
    const threadId = z.uuid().parse(match![1]);
    if (match![2] === 'execution-lease') {
      const lease = executionLease.parse(await readJsonBody(request, 512));
      const thread = getConversationThread(ctx.db, threadId);
      const environment = thread?.environmentId && getEnvironment(ctx.db, thread.environmentId);
      const host = thread && getHost(ctx.db, thread.hostId);
      if (!thread || thread.archivedAt !== null || thread.parentThreadId || thread.originPluginId !== 'sdk'
        || !['starting', 'active', 'idle'].includes(thread.status) || !host || host.isPrimary || host.destroyedAt !== null
        || host.enrollmentCapability !== 'execution' || !environment || environment.hostId !== host.id || environment.projectId !== thread.projectId
        || environment.status !== 'ready' || environment.workspaceProvisionType !== 'managed-worktree' || !environment.isWorktree) throw new Error('Invalid lease binding');
      const result = await ctx.hostHub.callHostOnlineRpc<{ threadId: string; expiresAt: number }>({ hostId: host.id, timeoutMs: 5_000,
        command: { type: 'thread.lease.renew', threadId, environmentId: environment.id, ...lease } });
      if (result.threadId !== threadId || result.expiresAt !== lease.expiresAt || result.expiresAt <= Date.now()) throw new Error('Unconfirmed lease');
      sendJson(response, 200, { ok: true, threadId, expiresAt: result.expiresAt });
    } else sendJson(response, 200, await liveControl(ctx, threadId, await readJsonBody(request, 64 * 1024)));
  } catch {
    sendJson(response, 409, { error: 'live-control-unavailable' });
  }
  return true;
}
