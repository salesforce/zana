import { conversationConfigureContext } from '../services/threads/conversation-session-tools.js';
import { remoteInteractionSurface } from '../services/threads/interaction-surface.js';
import { MAX_MAIN_CEILING_MS } from '@zana-ai/zcc-domain/native-tool-policy-budget';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { NativeToolPolicyRequestFieldsSchema } from '@zana-ai/zcc-contracts/runtime';
import { decideMainOwnedToolPolicy } from '../plugins/native-tool-policy.js';
import { hostToolInvocations } from '../plugins/tool-settled-correlation.js';
import { NATIVE_TOOL_SETTLED_OUTPUT_MAX_CHARS } from '@zana-ai/zcc-contracts/runtime';
import { CliCallbackRequestSchema, CLI_CALLBACK_MAX_ACTIVE, CLI_CALLBACK_MAX_ACTIVE_NATIVE_TOOL, CLI_CALLBACK_MAX_BODY_BYTES, isCliNativeToolPath } from '@zana-ai/zcc-contracts/cli-callbacks';
import { CliCallbackError } from '../services/launch/cli-callback-authority.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  HOST_RPC_PROTOCOL_VERSION,
  HostEnrollRequestSchema,
  HostEnrollResponseSchema
} from '@zana-ai/zcc-contracts/host-rpc';
import { getConversationThread, getHost, getPrimaryHost, getThreadPluginMetadata, upsertHost } from '@zana-ai/zcc-db';
import { productServerHasDesktopCredential } from './cli-agent-ops.js';
import {
  hostDaemonInteractiveInterruptRequestSchema,
  hostDaemonInteractiveRequestSchema,
  hostDaemonToolCallRequestSchema,
  hostDaemonToolCallResponseSchema
} from '@zana-ai/zcc-host-daemon-contract';
import { isAllowedHostInternalHost, requestHostHeader, resolvePublicAppUrl } from './public-app-url.js';
import { generateHostKey, hashHostKey, hostKeyMatches } from './host-hub.js';
import { headerValue } from './browser-request-guard.js';
import { beginSlowJson, readJsonBody, sendJson } from './json.js';
import { sendHostArtifactFile } from './host-artifact-response.js';
import type { ProductHttpContext } from './product-context.js';
import { machineIdentity } from '../../../../services/mobile-relay/machine-routes.mjs';
import {
  invokeHostSessionTool,
  isHostSessionTool
} from '../services/threads/host-session-tools.js';

function tokenMatches(received: string, expected: string): boolean {
  const left = Buffer.from(received);
  const right = Buffer.from(expected);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function bearerToken(headers: IncomingMessage['headers']): string | null {
  const value = headerValue(headers, 'authorization');
  if (!value) return null;
  const prefix = 'Bearer ';
  if (!value.toLowerCase().startsWith(prefix.toLowerCase())) return null;
  const token = value.slice(prefix.length).trim();
  return token.length > 0 ? token : null;
}

function publicOrigin(ctx: ProductHttpContext): string | undefined {
  return resolvePublicAppUrl({ configUrl: ctx.config.getConfig().publicAppUrl });
}

function hostInternalAllowed(request: IncomingMessage, ctx: ProductHttpContext): boolean {
  return isAllowedHostInternalHost(requestHostHeader(request), publicOrigin(ctx));
}

function hasBrowserOrigin(request: IncomingMessage): boolean {
  const origin = headerValue(request.headers, 'origin');
  return origin !== undefined && origin.length > 0;
}

export function createHostDaemonWebSocketServer(): WebSocketServer {
  return new WebSocketServer({ noServer: true });
}

export async function handleHostInternalHttp(
  request: IncomingMessage,
  response: ServerResponse,
  ctx: ProductHttpContext
): Promise<boolean> {
  const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
  const pathname = requestUrl.pathname.replace(/\/$/, '') || '/';

  if (pathname === '/internal/hosts/enroll') {
    return handleHostEnroll(request, response, ctx);
  }
  if (
    pathname === '/internal/hosts/interactive-request'
    || pathname === '/internal/hosts/interactive-request/interrupt'
  ) {
    return handleHostInteractiveRequest(request, response, ctx, pathname);
  }
  if (pathname === '/internal/hosts/tool-call') {
    return handleHostToolCall(request, response, ctx);
  }
  if (pathname === '/internal/hosts/native-tool-policy') {
    return handleHostNativeToolPolicy(request, response, ctx);
  }
  if (pathname === '/internal/hosts/tool-settled') {
    return handleHostToolSettled(request, response, ctx);
  }
  if (pathname === '/internal/hosts/cli-callback') {
    return handleHostCliCallback(request, response, ctx);
  }
  if (pathname.startsWith('/internal/plugins/')) {
    return handlePluginHostArtifact(request, response, ctx, pathname);
  }
  return false;
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CORRELATION_ID_SHAPE = /^[A-Za-z0-9._-]{8,64}$/;

function logEnrollRejection(request: IncomingMessage, reason: string, hostId: string | undefined): void {
  const supplied = headerValue(request.headers, 'x-zcc-correlation-id');
  const correlationId = supplied && CORRELATION_ID_SHAPE.test(supplied) ? supplied : randomUUID();
  const host = hostId && UUID_SHAPE.test(hostId) ? hostId : undefined;
  // Local diagnosis only; never log the token, its digest, or any join code.
  console.warn('host enroll rejected', `reason=${reason}`, `hostId=${host ?? '-'}`, `correlationId=${correlationId}`);
}

function diagnoseEnrollUnauthorized(
  request: IncomingMessage,
  ctx: ProductHttpContext,
  token: string | null,
  connectHost: string | undefined
): void {
  const claimedHost = connectHost && UUID_SHAPE.test(connectHost) ? connectHost : undefined;
  const check = token ? ctx.joinCodes.inspect(token, claimedHost) : { ok: false as const, reason: 'missing' as const, hostId: undefined };
  logEnrollRejection(request, check.ok ? 'not_authorized' : check.reason, claimedHost ?? (check.ok ? undefined : check.hostId));
}

/** Lost-response retries per redeemed code; the window is the code's own expiry. */
export const MAX_ENROLL_RECOVERIES = 3;
const enrollRecoveries = new WeakMap<object, Map<string, { count: number; expiresAt: number }>>();

function takeEnrollRecovery(ctx: ProductHttpContext, code: { joinCode: string; expiresAt: number }, now = Date.now()): boolean {
  let counts = enrollRecoveries.get(ctx.joinCodes);
  if (!counts) enrollRecoveries.set(ctx.joinCodes, counts = new Map());
  for (const [key, entry] of counts) if (entry.expiresAt <= now) counts.delete(key);
  const key = createHash('sha256').update(code.joinCode).digest('hex');
  const entry = counts.get(key) ?? { count: 0, expiresAt: code.expiresAt };
  if (entry.count >= MAX_ENROLL_RECOVERIES) return false;
  entry.count += 1;
  counts.set(key, entry);
  return true;
}

async function handleHostEnroll(
  request: IncomingMessage,
  response: ServerResponse,
  ctx: ProductHttpContext
): Promise<boolean> {
  if (!hostInternalAllowed(request, ctx)) {
    sendJson(response, 403, { error: 'host is not a loopback app origin' });
    return true;
  }
  if (hasBrowserOrigin(request)) {
    sendJson(response, 403, { error: 'host enroll is not a browser origin' });
    return true;
  }

  const token = bearerToken(request.headers);
  const joinPeek = token ? ctx.joinCodes.peek(token) : null;
  // Set by the Connect machine route class from its DB row; both capabilities (execution, peer.forward) arrive here.
  const connectHost = headerValue(request.headers, 'x-zcc-connect-machine-host');
  // An already-redeemed, unexpired code: a retry after the enroll response was lost (peek and recovered are exclusive).
  const recovered = token && connectHost && !joinPeek ? ctx.joinCodes.recovered(token) : null;
  const loopback = Boolean(token && tokenMatches(token, ctx.enrollToken));
  if (!joinPeek && !recovered && !loopback) {
    diagnoseEnrollUnauthorized(request, ctx, token, connectHost);
    sendJson(response, 401, { error: 'unauthorized' });
    return true;
  }

  if ((request.method ?? 'GET').toUpperCase() !== 'POST') {
    sendJson(response, 405, { error: 'method not allowed' });
    return true;
  }

  let body: unknown;
  try {
    body = await readJsonBody(request);
  } catch {
    sendJson(response, 400, { error: 'invalid JSON' });
    return true;
  }

  const reportedVersion = body && typeof body === 'object' && 'protocolVersion' in body
    ? (body as { protocolVersion?: unknown }).protocolVersion
    : undefined;
  if (typeof reportedVersion === 'number' && reportedVersion !== HOST_RPC_PROTOCOL_VERSION) {
    sendJson(response, 409, { error: 'incompatible host-rpc protocol version' });
    return true;
  }

  const parsed = HostEnrollRequestSchema.safeParse(body);
  if (!parsed.success) {
    sendJson(response, 400, { error: 'invalid enroll request' });
    return true;
  }
  if (connectHost && (headerValue(request.headers, 'x-zcc-connect-machine-instance') !== ctx.productInstanceId || (joinPeek ?? recovered)?.hostId !== connectHost)) {
    logEnrollRejection(request, 'host_mismatch', connectHost);
    sendJson(response, 403, { error: 'machine enrollment does not belong to this instance and host' });
    return true;
  }
  if ((joinPeek ?? recovered) && parsed.data.hostId && parsed.data.hostId !== (joinPeek ?? recovered)!.hostId) {
    logEnrollRejection(request, 'host_mismatch', (joinPeek ?? recovered)!.hostId);
    sendJson(response, 400, { error: 'join code hostId mismatch' });
    return true;
  }

  // Deterministic per code so a retry after a lost response receives the same key; random for loopback enrollment.
  const hostKey = connectHost && token ? createHmac('sha256', token).update(`connect-host:${ctx.productInstanceId}`).digest('base64url') : generateHostKey();
  if (recovered) {
    const host = getHost(ctx.db, recovered.hostId);
    // Replays return the existing identity only: no write, no new key, no capability change.
    if (!host || host.destroyedAt || !hostKeyMatches(hostKey, host.hostKeyHash)) {
      sendJson(response, 403, { error: 'enrollment no longer active' });
      return true;
    }
    if (!takeEnrollRecovery(ctx, recovered)) {
      sendJson(response, 403, { error: 'enrollment recovery limit reached' });
      return true;
    }
    sendJson(response, 201, HostEnrollResponseSchema.parse({ protocolVersion: HOST_RPC_PROTOCOL_VERSION, hostId: host.id, hostKey }));
    return true;
  }
  const host = ctx.db.sqlite.transaction(() => {
    const join = token && joinPeek ? ctx.joinCodes.redeem(token) : null;
    if (joinPeek && !join) throw new Error('enrollment already consumed');
    const hostId = join?.hostId ?? parsed.data.hostId;
    // Enrollment rotates credentials, not the user's machine display name.
    const existing = hostId ? getHost(ctx.db, hostId) : null;
    // A forward-only code may only create a fresh forward-only machine; it never downgrades an executable one.
    // Execution codes pass no capability, so an existing forward-only machine is never widened by re-enrollment.
    if (join?.enrollmentCapability === 'peer.forward' && existing && existing.enrollmentCapability !== 'peer.forward') {
      throw new Error('forward-only enrollment cannot replace an execution machine');
    }
    return upsertHost(ctx.db, {
      ...(join?.enrollmentCapability === 'peer.forward' ? { enrollmentCapability: 'peer.forward' as const } : {}),
      id: hostId,
      name: existing?.name ?? parsed.data.hostName,
      hostKeyHash: hashHostKey(hostKey),
      isPrimary: join ? false : undefined,
      homeDir: parsed.data.homeDir
    });
  })();
  ctx.hostHub.getSession(host.id)?.socket.close(4003, 'host-credentials-rotated');
  ctx.hostHub.detach(host.id, 'host-credentials-rotated');
  ctx.hub.emit('hosts:changed', undefined);
  sendJson(response, 201, HostEnrollResponseSchema.parse({
    protocolVersion: HOST_RPC_PROTOCOL_VERSION,
    hostId: host.id,
    hostKey
  }));
  return true;
}

/** Callers still reading their body; the class pools below only know a callback's path once it is parsed. */
/** Readers may hold both class pools' worth of slots, so neither class can be starved before its path is known. */
const MAX_READING_CLI_CALLBACKS = CLI_CALLBACK_MAX_ACTIVE + CLI_CALLBACK_MAX_ACTIVE_NATIVE_TOOL;
let readingCliCallbackRequests = 0;
let activeCliCallbackRequests = 0;
/** Reserved so long /mcp and question callbacks cannot starve the per-tool-call policy hook; each call is bounded by the 3s policy deadline, and the authority enforces the per-session budget. */
let activeNativeToolCallbackRequests = 0;
async function handleHostCliCallback(request: IncomingMessage, response: ServerResponse, ctx: ProductHttpContext): Promise<boolean> {
  const auth = authenticateHostCall(request, new URL(request.url ?? '/', 'http://127.0.0.1'), ctx);
  if ('error' in auth) { sendJson(response, auth.status, { error: auth.error }); return true; }
  if (request.headers['sec-fetch-site'] !== undefined || request.headers.origin !== undefined) {
    sendJson(response, 403, { error: 'CLI callback is not a browser route' }); return true;
  }
  if (request.method !== 'POST') { sendJson(response, 405, { error: 'method not allowed' }); return true; }
  if (!ctx.cliCallbacks) { sendJson(response, 503, { error: 'CLI callback owner is unavailable' }); return true; }
  if (readingCliCallbackRequests >= MAX_READING_CLI_CALLBACKS) { sendJson(response, 429, { error: 'CLI callback capacity reached' }); return true; }
  readingCliCallbackRequests++;
  let reading = true, nativeTool: boolean | undefined;
  const controller = new AbortController(), onClose = () => controller.abort();
  response.once('close', onClose);
  const bodyTimer = setTimeout(() => request.destroy(), 15_000);
  try {
    let body: unknown;
    try { body = await readJsonBody(request, 4 * Math.ceil(CLI_CALLBACK_MAX_BODY_BYTES / 3) + 16_384); }
    catch { if (!response.destroyed) sendJson(response, 400, { error: 'invalid callback request' }); return true; }
    finally { clearTimeout(bodyTimer); }
    const parsed = CliCallbackRequestSchema.safeParse(body);
    if (!parsed.success) { sendJson(response, 400, { error: 'invalid callback request' }); return true; }
    nativeTool = isCliNativeToolPath(parsed.data.path);
    if (nativeTool ? activeNativeToolCallbackRequests >= CLI_CALLBACK_MAX_ACTIVE_NATIVE_TOOL : activeCliCallbackRequests >= CLI_CALLBACK_MAX_ACTIVE) { sendJson(response, 429, { error: 'CLI callback capacity reached' }); return true; }
    readingCliCallbackRequests--; reading = false;
    if (nativeTool) activeNativeToolCallbackRequests++; else activeCliCallbackRequests++;
    const result = await ctx.cliCallbacks.forward(auth.hostId, parsed.data, controller.signal);
    if (!response.destroyed) sendJson(response, 200, result);
  } catch (error) {
    if (!response.destroyed) sendJson(response, error instanceof CliCallbackError ? error.status : 502, { error: 'CLI callback unavailable or not authorized' });
  } finally {
    clearTimeout(bodyTimer); response.off('close', onClose); controller.abort();
    if (reading) readingCliCallbackRequests--;
    else if (nativeTool) activeNativeToolCallbackRequests--; else activeCliCallbackRequests--;
  }
  return true;
}

function authenticateHostCall(
  request: IncomingMessage,
  requestUrl: URL,
  ctx: ProductHttpContext
): { hostId: string } | { error: string; status: number } {
  if (!hostInternalAllowed(request, ctx)) {
    return { error: 'host is not a loopback app origin', status: 403 };
  }
  if (hasBrowserOrigin(request)) {
    return { error: 'host call is not a browser origin', status: 403 };
  }
  const machine = machineIdentity(request.headers);
  const hostId = headerValue(request.headers, 'x-zcc-host-id') ?? requestUrl.searchParams.get('hostId');
  const hostKey = bearerToken(request.headers) ?? requestUrl.searchParams.get('hostKey');
  if (!hostId || !hostKey) {
    return { error: 'unauthorized', status: 401 };
  }
  if (machine && machine.hostId !== hostId) {
    return { error: 'machine credential is bound to another host', status: 403 };
  }
  const host = getHost(ctx.db, hostId);
  if (!host || host.destroyedAt || !hostKeyMatches(hostKey, host.hostKeyHash)) {
    return { error: 'unauthorized', status: 401 };
  }
  if (host.enrollmentCapability !== 'execution') {
    return { error: 'host enrollment does not authorize execution', status: 403 };
  }
  return { hostId };
}

const hostNativeToolPolicySchema = NativeToolPolicyRequestFieldsSchema.pick({ threadId: true, toolName: true, input: true }).extend({
  threadId: z.string().min(1).max(256),
  providerThreadId: z.string().min(1).max(256),
  callId: z.string().min(1).max(512),
  sessionId: z.string().min(1).max(256),
  providerId: z.string().min(1).max(256)
}).strict();
let activeNativeToolPolicies = 0;

async function handleHostNativeToolPolicy(request: IncomingMessage, response: ServerResponse, ctx: ProductHttpContext): Promise<boolean> {
  const auth = authenticateHostCall(request, new URL(request.url ?? '/', 'http://127.0.0.1'), ctx);
  if ('error' in auth) { sendJson(response, auth.status, { error: auth.error }); return true; }
  if (request.headers['sec-fetch-site'] !== undefined) { sendJson(response, 403, { error: 'native policy is not a browser route' }); return true; }
  if (request.method !== 'POST') { sendJson(response, 405, { error: 'method not allowed' }); return true; }
  const deny = (reason: string) => { if (!response.destroyed) sendJson(response, 200, { action: 'deny', reason }); };
  if (activeNativeToolPolicies >= 128) { deny('native policy capacity reached'); return true; }
  activeNativeToolPolicies++;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bodyTimer = setTimeout(() => request.destroy(), 10_000);
  try {
    const body = await readJsonBody(request, 1024 * 1024);
    clearTimeout(bodyTimer);
    const parsed = hostNativeToolPolicySchema.safeParse(body);
    if (!parsed.success) { deny('invalid native policy request'); return true; }
    const input = parsed.data;
    const session = ctx.hostHub.getSession(auth.hostId);
    const thread = getConversationThread(ctx.db, input.threadId);
    if (!session || session.instanceId !== input.sessionId || session.socket.readyState !== session.socket.OPEN
      || !thread || thread.hostId !== auth.hostId || thread.providerId !== input.providerId
      || thread.providerThreadId !== input.providerThreadId || thread.archivedAt
      || thread.status === 'stopping' || thread.status === 'error') {
      deny('native policy thread is not live on this host'); return true;
    }
    const invocationId = createHash('sha256').update(JSON.stringify([
      auth.hostId, session.instanceId, thread.id, thread.providerId, thread.providerThreadId,
      input.callId, input.toolName, input.input
    ])).digest('hex');
    const decision = await Promise.race([
      decideMainOwnedToolPolicy(ctx.plugins, { invocationId, threadId: thread.id,
        projectId: thread.projectId, profile: thread.providerId, toolName: input.toolName, input: input.input }, thread.providerId),
      new Promise<{ action: 'deny'; reason: string }>(resolve => {
        timer = setTimeout(() => resolve({ action: 'deny', reason: 'native policy timed out' }), MAX_MAIN_CEILING_MS);
      })
    ]);
    // Recheck after plugin work: a late allow cannot authorize a replaced session.
    const current = getConversationThread(ctx.db, thread.id);
    if (response.destroyed || ctx.hostHub.getSession(auth.hostId) !== session
      || session.socket.readyState !== session.socket.OPEN || !current || current.hostId !== auth.hostId
      || current.providerId !== thread.providerId || current.providerThreadId !== thread.providerThreadId
      || current.projectId !== thread.projectId || current.environmentId !== thread.environmentId
      || current.archivedAt || current.status === 'stopping' || current.status === 'error') {
      deny('native policy session ended'); return true;
    }
    if (decision.action === 'allow') {
      hostToolInvocations.remember(`${auth.hostId}\u0000${session.instanceId}\u0000${thread.id}`, input.callId, invocationId);
    }
    sendJson(response, 200, decision);
  } catch (error) {
    // Never log the body: it carries tool input.
    console.error(`[native-tool-policy] host ${auth.hostId} request failed; denying: ${error instanceof Error ? error.name : 'error'}`);
    deny('native policy unavailable or invalid');
  } finally {
    clearTimeout(bodyTimer); clearTimeout(timer); activeNativeToolPolicies--;
  }
  return true;
}

const hostToolSettledSchema = z.object({
  sessionId: z.string().min(1).max(256),
  providerId: z.string().min(1).max(256),
  threadId: z.string().min(1).max(256),
  providerThreadId: z.string().min(1).max(256),
  callId: z.string().min(1).max(512),
  toolName: z.string().min(1).max(512).regex(/^[^\x00-\x1f\x7f]+$/),
  state: z.enum(['succeeded', 'failed', 'cancelled']),
  durationMs: z.number().int().min(0).max(24 * 60 * 60 * 1000),
  exitCode: z.number().int().optional(),
  outputBytes: z.number().int().min(0).optional(),
  output: z.string().max(NATIVE_TOOL_SETTLED_OUTPUT_MAX_CHARS).optional()
}).strict();

/**
 * Observational completion of a Modern native tool call (OBL-011). Answers 204
 * as soon as the call is validated so a slow plugin can never delay the host;
 * delivery to plugins is fire-and-forget, the body is never logged, and any
 * problem drops the event.
 */
async function handleHostToolSettled(request: IncomingMessage, response: ServerResponse, ctx: ProductHttpContext): Promise<boolean> {
  const auth = authenticateHostCall(request, new URL(request.url ?? '/', 'http://127.0.0.1'), ctx);
  if ('error' in auth) { sendJson(response, auth.status, { error: auth.error }); return true; }
  if (request.headers['sec-fetch-site'] !== undefined) { sendJson(response, 403, { error: 'tool settled is not a browser route' }); return true; }
  if (request.method !== 'POST') { sendJson(response, 405, { error: 'method not allowed' }); return true; }
  const bodyTimer = setTimeout(() => request.destroy(), 10_000);
  try {
    const body = await readJsonBody(request, 256 * 1024);
    clearTimeout(bodyTimer);
    const parsed = hostToolSettledSchema.safeParse(body);
    if (!parsed.success) { sendJson(response, 400, { error: 'invalid tool settled event' }); return true; }
    const event = parsed.data;
    const session = ctx.hostHub.getSession(auth.hostId);
    const thread = getConversationThread(ctx.db, event.threadId);
    if (!session || session.instanceId !== event.sessionId || session.socket.readyState !== session.socket.OPEN
      || !thread || thread.hostId !== auth.hostId || thread.providerId !== event.providerId
      || thread.providerThreadId !== event.providerThreadId) {
      sendJson(response, 409, { error: 'tool settled thread is not live on this host' }); return true;
    }
    const invocationId = hostToolInvocations.take(`${auth.hostId}\u0000${session.instanceId}\u0000${thread.id}`, event.callId);
    response.statusCode = 204;
    response.end();
    if (invocationId === undefined) return true;
    void ctx.plugins
      ?.emitToolSettled({
        invocationId,
        threadId: thread.id,
        projectId: thread.projectId,
        providerId: thread.providerId,
        toolName: event.toolName,
        state: event.state,
        durationMs: event.durationMs,
        ...(event.exitCode !== undefined ? { exitCode: event.exitCode } : {}),
        ...(event.outputBytes !== undefined ? { outputBytes: event.outputBytes } : {}),
        ...(event.output !== undefined ? { output: event.output } : {})
      })
      .catch(() => console.error('[plugins] tool.settled delivery failed'));
  } catch {
    if (!response.headersSent) sendJson(response, 400, { error: 'invalid tool settled event' });
  } finally {
    clearTimeout(bodyTimer);
  }
  return true;
}

async function handleHostInteractiveRequest(
  request: IncomingMessage,
  response: ServerResponse,
  ctx: ProductHttpContext,
  pathname: string
): Promise<boolean> {
  const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
  const auth = authenticateHostCall(request, requestUrl, ctx);
  if ('error' in auth) {
    sendJson(response, auth.status, { error: auth.error });
    return true;
  }
  if ((request.method ?? 'GET').toUpperCase() !== 'POST') {
    sendJson(response, 405, { error: 'method not allowed' });
    return true;
  }
  let body: unknown;
  try {
    body = await readJsonBody(request);
  } catch {
    sendJson(response, 400, { error: 'invalid JSON' });
    return true;
  }

  if (pathname.endsWith('/interrupt')) {
    const parsed = hostDaemonInteractiveInterruptRequestSchema.safeParse(body);
    if (!parsed.success) {
      sendJson(response, 400, { error: 'invalid interrupt request' });
      return true;
    }
    const interruptible = parsed.data.threadIds.filter((threadId) => {
      const thread = getConversationThread(ctx.db, threadId);
      return thread?.hostId === auth.hostId;
    });
    const interrupted = ctx.pendingInteractions.interruptPendingInteractionsForThreads({
      providerId: parsed.data.providerId,
      threadIds: interruptible,
      reason: parsed.data.reason
    });
    sendJson(response, 200, {
      ok: true,
      interactionIds: interrupted.map((row) => row.id)
    });
    return true;
  }

  const parsed = hostDaemonInteractiveRequestSchema.safeParse(body);
  if (!parsed.success) {
    sendJson(response, 400, { error: 'invalid interactive request' });
    return true;
  }
  const thread = getConversationThread(ctx.db, parsed.data.interaction.threadId);
  if (!thread) {
    sendJson(response, 200, { outcome: 'rejected', reason: 'Thread does not exist' });
    return true;
  }
  if (thread.hostId !== auth.hostId) {
    sendJson(response, 403, { error: 'thread does not belong to this host' });
    return true;
  }
  sendJson(response, 200, ctx.pendingInteractions.registerPendingInteraction(parsed.data.interaction));
  return true;
}

async function handleHostToolCall(
  request: IncomingMessage,
  response: ServerResponse,
  ctx: ProductHttpContext
): Promise<boolean> {
  const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
  const auth = authenticateHostCall(request, requestUrl, ctx);
  if ('error' in auth) {
    sendJson(response, auth.status, { error: auth.error });
    return true;
  }
  if ((request.method ?? 'GET').toUpperCase() !== 'POST') {
    sendJson(response, 405, { error: 'method not allowed' });
    return true;
  }
  let body: unknown;
  try {
    body = await readJsonBody(request);
  } catch {
    sendJson(response, 400, { error: 'invalid JSON' });
    return true;
  }
  const parsed = hostDaemonToolCallRequestSchema.safeParse(body);
  if (!parsed.success) {
    sendJson(response, 400, { error: 'invalid tool call request' });
    return true;
  }
  const thread = getConversationThread(ctx.db, parsed.data.threadId);
  if (!thread) {
    sendJson(response, 200, hostDaemonToolCallResponseSchema.parse({
      success: false,
      contentItems: [{ type: 'inputText', text: `Unknown thread: ${parsed.data.threadId}` }]
    }));
    return true;
  }
  if (thread.hostId !== auth.hostId) {
    sendJson(response, 403, { error: 'thread does not belong to this host' });
    return true;
  }
  if (isHostSessionTool(parsed.data.tool)) {
    sendJson(response, 200, hostDaemonToolCallResponseSchema.parse(
      await invokeHostSessionTool(ctx, {
        name: parsed.data.tool,
        threadId: thread.id,
        projectId: thread.projectId,
        input: parsed.data.arguments
      })
    ));
    return true;
  }
  if (!ctx.plugins) {
    sendJson(response, 200, hostDaemonToolCallResponseSchema.parse({
      success: false,
      contentItems: [{ type: 'inputText', text: `Unsupported tool: ${parsed.data.tool}` }]
    }));
    return true;
  }

  // Dots cannot occur in plugin registration names. A program can only narrow
  // a live plugin read, and its policy sees the canonical tool name.
  const program = /^program\.([a-z][a-z0-9_-]{0,47})\.([a-zA-Z0-9_-]+)$/.exec(parsed.data.tool);
  const toolName = program?.[2] ?? parsed.data.tool;
  if (parsed.data.tool.startsWith('program.') && (!program || isHostSessionTool(toolName))) {
    sendJson(response, 200, { success: false, contentItems: [{ type: 'inputText', text: 'Invalid program read' }] });
    return true;
  }
  const ac = new AbortController();
  const onClose = () => ac.abort();
  response.on('close', onClose);
  // Policy and plugin tools can wait on a person (a question card) far longer than
  // the daemon's fetch or the pairing relay would hold a silent response.
  const reply = beginSlowJson(response);
  try {
    const policy = await ctx.plugins.decideToolPolicy({
      invocationId: randomUUID(),
      threadId: thread.id,
      surface: 'modern',
      projectId: thread.projectId,
      providerId: thread.providerId,
      toolName,
      input: (parsed.data.arguments ?? {}) as Record<string, unknown>
    });
    if (policy.action === 'deny') {
      reply.send(hostDaemonToolCallResponseSchema.parse({
        success: false,
        contentItems: [{ type: 'inputText', text: `Tool "${toolName}" denied: ${policy.reason}` }]
      }));
      return true;
    }
    const result = await ctx.plugins.invokeAgentTool({
      name: toolName,
      ...(program ? { program: {
        namespace: program[1]!,
        configuration: conversationConfigureContext(ctx, { threadId: thread.id, projectId: thread.projectId })
      } } : {}),
      input: parsed.data.arguments,
      ctx: {
        threadId: thread.id,
        projectId: thread.projectId,
        desktopPresentation: !remoteInteractionSurface(ctx.db, thread.id) && productServerHasDesktopCredential()
          && thread.hostId === getPrimaryHost(ctx.db)?.id && (thread.visibility === 'visible' || isPluginPanelThread(ctx.db, thread)) && !thread.archivedAt,
        signal: ac.signal
      }
    });
    reply.send(hostDaemonToolCallResponseSchema.parse(result));
  } catch (error) {
    reply.send(hostDaemonToolCallResponseSchema.parse({
      success: false,
      contentItems: [{
        type: 'inputText',
        text: `Tool "${parsed.data.tool}" failed: ${error instanceof Error ? error.message : String(error)}`
      }]
    }));
  } finally {
    reply.stop();
    response.removeListener('close', onClose);
  }
  return true;
}

const PLUGIN_HOST_ARTIFACT_PATH = /^\/internal\/plugins\/([^/]+)\/host\/([^/]+)$/u;
const HOST_ARTIFACT_DIGEST = /^[a-f0-9]{64}$/u;

async function handlePluginHostArtifact(
  request: IncomingMessage,
  response: ServerResponse,
  ctx: ProductHttpContext,
  pathname: string
): Promise<boolean> {
  const matched = PLUGIN_HOST_ARTIFACT_PATH.exec(pathname);
  if (!matched) return false;
  const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
  const auth = authenticateHostCall(request, requestUrl, ctx);
  if ('error' in auth) {
    sendJson(response, auth.status, { error: auth.error });
    return true;
  }
  const method = (request.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    sendJson(response, 405, { error: 'method not allowed' });
    return true;
  }
  const pluginId = decodeURIComponent(matched[1] ?? '');
  const digest = matched[2] ?? '';
  const notFound = () => {
    sendJson(response, 404, { error: 'not found' });
  };
  if (!HOST_ARTIFACT_DIGEST.test(digest)) {
    notFound();
    return true;
  }
  const artifact = ctx.pluginHostArtifacts.get(pluginId);
  if (artifact === undefined || artifact.digest !== digest) {
    notFound();
    return true;
  }
  const sent = await sendHostArtifactFile(response, {
    path: artifact.path,
    byteLength: artifact.byteLength,
    digest,
    headOnly: method === 'HEAD'
  });
  if (!sent) {
    notFound();
    return true;
  }
  return true;
}

export function handleHostInternalUpgrade(
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  ctx: ProductHttpContext,
  wss: WebSocketServer
): boolean {
  const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
  if (requestUrl.pathname !== '/internal/hosts/ws' && requestUrl.pathname !== '/internal/hosts/ws/') {
    return false;
  }

  if (!hostInternalAllowed(request, ctx)) {
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return true;
  }
  if (hasBrowserOrigin(request)) {
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return true;
  }

  const hostId = headerValue(request.headers, 'x-zcc-host-id') ?? requestUrl.searchParams.get('hostId');
  const hostKey = bearerToken(request.headers) ?? requestUrl.searchParams.get('hostKey');
  if (!hostId || !hostKey) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return true;
  }
  const host = getHost(ctx.db, hostId);
  if (!host || host.destroyedAt || !hostKeyMatches(hostKey, host.hostKeyHash)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return true;
  }
  if (!connectSocketAllowed(request, ctx, hostId, host.enrollmentCapability)) {
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return true;
  }

  wss.handleUpgrade(request, socket, head, (ws: WebSocket) => {
    const timer = setTimeout(() => {
      ws.close();
    }, 5_000);
    ws.once('message', (raw) => {
      clearTimeout(timer);
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.toString()) as unknown;
      } catch {
        ws.close();
        return;
      }
      if (!ctx.hostHub.acceptHello(ws, hostId, parsed)) {
        ws.close(4002, 'protocol-mismatch');
      }
    });
  });
  return true;
}

/**
 * A Connect-routed host socket must match its attested machine: it opens only its own host on this instance.
 * A forward-only host may hold the socket (it receives peer.forward/peer.control) but never passes authenticateHostCall.
 */
function connectSocketAllowed(request: IncomingMessage, ctx: ProductHttpContext, hostId: string, capability: string | undefined): boolean {
  const machine = machineIdentity(request.headers);
  if (!machine) return !headerValue(request.headers, 'x-zcc-connect-machine-host');
  return machine.hostId === hostId && machine.instanceId === ctx.productInstanceId
    && (capability === 'execution' || capability === 'peer.forward');
}

/**
 * Side-panel agent threads are hidden by design (they belong to the open plugin
 * page, not the Agents list) yet drive that page's desktop UI. Only the
 * host-written panelAgent binding qualifies; tool arguments cannot assert it.
 */
function isPluginPanelThread(
  db: Parameters<typeof getThreadPluginMetadata>[0],
  thread: { id: string; originPluginId?: string | null }
): boolean {
  if (!thread.originPluginId) return false;
  const { metadata, corrupt } = getThreadPluginMetadata(db, thread.id, thread.originPluginId);
  const binding = metadata.panelAgent;
  return !corrupt && !!binding && typeof binding === 'object' && !Array.isArray(binding);
}
