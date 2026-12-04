import type { IncomingMessage, ServerResponse } from 'node:http';
import { getConversationThread, getHost } from '@zana-ai/zcc-db';
import { verifySessionControlCredential } from '@zana-ai/zcc-host-daemon/control-credential';
import {
  THREAD_SETTINGS_PROOF_HEADER,
  threadSettingsRequestSchema,
  type ThreadSettingsResponse
} from '@zana-ai/zcc-server-contract';
import { headerValue } from './browser-request-guard.js';
import { readJsonBody, sendJson } from './json.js';
import type { ProductHttpContext } from './product-context.js';
import { bearerToken, SESSION_ID_HEADER } from './sessions-self-api.js';
import { ThreadCreateError } from './thread-create.js';
import { getThreadProvider } from '../services/threads/thread-provider-catalog.js';
import { scheduleConversationIdleFlush } from '../services/threads/conversation-lifecycle-outcome.js';
import type { SettingsActor } from '../services/threads/thread-permission-policy.js';

const SETTINGS_PATH = /^\/api\/v1\/threads\/([a-zA-Z0-9_-]{1,128})\/settings$/u;
const BODY_LIMIT = 4096;

/** Any of these marks the caller as an agent; markers can only lower trust. */
function isAgentAttributed(request: IncomingMessage): boolean {
  return Boolean(
    headerValue(request.headers, 'authorization')
    || headerValue(request.headers, 'x-zcc-session-token')
    || headerValue(request.headers, 'x-zcc-caller-credential')
    || headerValue(request.headers, SESSION_ID_HEADER)
  );
}

function deny(response: ServerResponse, threadId: string, status: number, error: string, message: string, reason: string): true {
  // Denials are logged with a bounded, sanitized reason (never a header or token value).
  console.warn(`[zcc] thread settings denied thread=${threadId.slice(0, 64)} reason=${reason.replace(/[^\w-]/gu, '').slice(0, 40)}`);
  sendJson(response, status, { error, message });
  return true;
}

/**
 * POST /api/v1/threads/:id/settings: change a thread's permission policy without a prompt.
 * Not a send: it bypasses the pending-interaction guard on purpose (an approval may be
 * exactly what the user is trying to get past). The global browser guard has already
 * rejected cross-origin and non-JSON mutations before this runs.
 */
export async function handleThreadSettingsApi(
  request: IncomingMessage,
  response: ServerResponse,
  ctx: ProductHttpContext,
  path: string,
  method: string
): Promise<boolean> {
  const match = path.match(SETTINGS_PATH);
  if (!match) return false;
  const threadId = match[1]!;
  if (method !== 'POST') {
    sendJson(response, 405, { error: 'method not allowed' });
    return true;
  }
  try {
    let body: unknown;
    try {
      body = await readJsonBody(request, BODY_LIMIT);
    } catch {
      sendJson(response, 400, { error: 'invalid_request', message: 'Body must be JSON under 4 KB.' });
      return true;
    }
    // Strict parse: only the three current modes; the deprecated `workspace-write` alias is a 400.
    const parsed = threadSettingsRequestSchema.safeParse(body);
    if (!parsed.success) {
      sendJson(response, 400, { error: 'invalid_request', message: 'permissionMode must be accept-edits, auto or full.' });
      return true;
    }
    const { permissionMode: mode, expectedRevision } = parsed.data;

    // Principal (D6). An agent marker outranks any proof: widening by an agent is always 403.
    let actor: SettingsActor;
    if (isAgentAttributed(request)) {
      const sessionId = headerValue(request.headers, SESSION_ID_HEADER);
      const token = bearerToken(request);
      if (!sessionId || !token || !verifySessionControlCredential(sessionId, token)) {
        return deny(response, threadId, 403, 'invalid_caller_credential', 'Agent callers need a valid session credential.', 'agent-credential');
      }
      const session = ctx.terminalSessions.get(sessionId);
      // The agent's own thread comes from its session record, never from the request.
      if (!session || session.threadId !== threadId) {
        return deny(response, threadId, 403, 'forbidden_agent', 'Agents may only change their own thread.', 'agent-not-own-thread');
      }
      actor = { kind: 'agent', sessionId };
    } else {
      const proof = headerValue(request.headers, THREAD_SETTINGS_PROOF_HEADER);
      if (!ctx.verifyUiSettings(proof, threadId, mode)) {
        return deny(response, threadId, 403, 'invalid_caller_credential',
          'Changing permissions requires a verified user confirmation.', 'proof');
      }
      actor = { kind: 'user' };
    }

    // Authorize: the thread, its project and its host must all be registered and live.
    const thread = getConversationThread(ctx.db, threadId);
    if (!thread) {
      // A terminal CLI Agent is not a conversation thread; it applies permissions on restart.
      if (ctx.terminalSessions.get(threadId) && actor.kind === 'user') {
        const result: ThreadSettingsResponse = {
          ok: true,
          result: { status: 'restart-required', revision: 0, reason: 'Terminal CLI Agents apply permission changes when restarted.' },
          permissionPolicy: null
        };
        sendJson(response, 200, result);
        return true;
      }
      sendJson(response, 404, { error: 'unknown-thread' });
      return true;
    }
    const host = getHost(ctx.db, thread.hostId);
    if (thread.visibility !== 'visible' || thread.archivedAt !== null
      || !ctx.toProjects().some((project) => project.id === thread.projectId)
      || !host || host.destroyedAt) {
      sendJson(response, 404, { error: 'unknown-thread' });
      return true;
    }
    const providerModes = getThreadProvider(thread.providerId)?.capabilities.permissionModes;
    if (providerModes && !providerModes.includes(mode)) {
      sendJson(response, 400, { error: 'unsupported_permission_mode', message: 'This provider does not support that permission mode.' });
      return true;
    }

    const outcome = await ctx.threadPermissionPolicy.change({
      thread, mode, actor, ...(expectedRevision !== undefined ? { expectedRevision } : {})
    });
    // Messages held behind an applying change (G8/D9) are retried now that it settled.
    if (outcome.kind === 'result') scheduleConversationIdleFlush(ctx, threadId);
    if (outcome.kind === 'forbidden') {
      return deny(response, threadId, 403, 'forbidden_agent', 'Agents may only narrow their own thread from a known mode.', outcome.reason);
    }
    if (outcome.kind === 'conflict') {
      sendJson(response, 409, { error: outcome.code, message: outcome.message, permissionPolicy: outcome.view });
      return true;
    }
    const payload: ThreadSettingsResponse = {
      ok: true,
      result: outcome.result,
      permissionPolicy: outcome.view,
      ...(outcome.fallback ? { fallback: outcome.fallback } : {}),
      ...(outcome.replayed ? { replayed: true } : {})
    };
    sendJson(response, 200, payload);
  } catch (error) {
    if (error instanceof ThreadCreateError) {
      sendJson(response, error.status, { error: error.code, message: error.message, ...(error.details ?? {}) });
    } else {
      console.error(`[thread-settings] thread ${threadId.slice(0, 64)} settings change failed`, error);
      sendJson(response, 500, { error: 'thread_settings_failed', message: 'Thread settings failed' });
    }
  }
  return true;
}
