import { createHash } from 'node:crypto';
import {
  NativeToolPolicyDecisionSchema,
  nativeToolPolicyInputFits,
  type NativeToolPolicyRequest
} from '@zana-ai/zcc-contracts/runtime';

/** The deny for a tool input over the runtime contract's limit; plugins are never asked. */
export const NATIVE_TOOL_INPUT_TOO_LARGE = 'tool input is larger than the 256 KiB native tool policy limit';

/** The live PTY session fields main asserts as a tool call's identity. */
export interface NativeToolPolicySession {
  readonly id: string;
  readonly projectId: string;
  readonly profile: string;
  readonly status: string;
  /** The thread main bound this PTY to, when it has one. */
  readonly threadId?: string;
}

export interface NativeToolPolicyHookDeps {
  /** Main's live PTY record for the URL's session, or null. */
  getSession(sessionId: string): NativeToolPolicySession | null;
  /** The plugin policy, or null when none is reachable: the call then fails closed. */
  decider(): ((request: NativeToolPolicyRequest) => Promise<unknown>) | null;
  /** Bounded diagnostics; never carries the tool input. */
  log?(message: string): void;
  /**
   * Persona denies for a Squad seat (#804), judged by main from its own live session record before the
   * plugin policy runs. Returns a deny reason, or null to continue. Absent for every non-seat deployment,
   * so a session without it behaves exactly as before. Must fail closed: throw or return a reason to deny.
   */
  seatDeny?(session: NativeToolPolicySession, call: NativeToolHookCall): { reason: string } | null;
  /** Records when an allowed call began, so its settled event can report a duration (OBL-011). */
  onAllowed?(invocationId: string): void;
}

export interface NativeToolHookCall {
  readonly invocationId: string;
  readonly toolName: string;
  readonly input: Record<string, unknown>;
}

const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\x00-\x1f\x7f]/.test(value);
/**
 * A `tool_use_id` may carry line breaks: Cursor's `Read` and `Write` ids are two parts joined by a newline
 * (`call-<uuid>-0\nfc_<uuid>_0`). It is only ever hashed into the invocation key, so tab and line breaks
 * are accepted here; every other control character is still refused.
 */
const validToolUseId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value);
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Deepest nesting a tool input may have; real tool inputs are far shallower. */
const MAX_INPUT_DEPTH = 64;

/** True when `value` nests deeper than `limit`. Iterative, so hostile depth cannot overflow the stack. */
function nestsDeeperThan(value: unknown, limit: number): boolean {
  const stack: Array<[unknown, number]> = [[value, 0]];
  while (stack.length > 0) {
    const [node, depth] = stack.pop() as [unknown, number];
    if (typeof node !== 'object' || node === null) continue;
    if (depth >= limit) return true;
    for (const child of Object.values(node)) stack.push([child, depth + 1]);
  }
  return false;
}

/**
 * Parse one PreToolUse event into the call a policy judges, or null (deny).
 * Claude Code's PreToolUse carries no `turn_id`; Codex's does, and a present
 * but malformed one is refused. One key formula serves both: it binds the
 * session and the call's whole content, so an identical retry replays its
 * decision while a body reusing a real `tool_use_id` with other content gets
 * a fresh one. `tool_input` must be an object (absent or null reads as `{}`)
 * so a policy never judges less than the key binds. Every other body key —
 * `session_id`, `cwd`, `transcript_path`, any forged identity — is ignored.
 */
export function parseNativeToolHookEvent(sessionId: string, body: string): NativeToolHookCall | null {
  try {
    const event: unknown = JSON.parse(body);
    if (!isObject(event)) return null;
    const turnId = event.turn_id ?? null;
    const toolUseId = event.tool_use_id;
    const toolName = event.tool_name;
    const input = event.tool_input ?? {};
    if ((turnId !== null && !validId(turnId)) || !validToolUseId(toolUseId) || !validId(toolName) || !isObject(input)) return null;
    // Deterministic across V8 versions: newer engines no longer overflow while re-serialising.
    if (nestsDeeperThan(input, MAX_INPUT_DEPTH)) return null;
    const invocationId = createHash('sha256')
      .update(JSON.stringify([sessionId, turnId, toolUseId, toolName, input]))
      .digest('hex');
    return { invocationId, toolName, input };
  } catch {
    // Unparseable, or too deeply nested to re-serialise.
    return null;
  }
}

/**
 * Main's `/hook/nativetool/:projectId/:sessionId` handler (OBL-004). Main owns
 * these PTYs, so it asserts the call's identity from the LIVE session record,
 * never the agent-supplied body, and asks the plugin policy over the server
 * runtime channel: the product HTTP route only knows product-registered
 * terminals. Null — unknown or exited session, a project the session is not
 * in, no policy, a malformed event, a failed or invalid reply — makes the
 * route deny. Input over the contract's limit is denied with its own reason.
 */
export function createNativeToolPolicyHook(deps: NativeToolPolicyHookDeps) {
  return async (projectId: string, sessionId: string, body: string): Promise<{ decision: 'allow' | 'deny'; reason: string } | null> => {
    const session = deps.getSession(sessionId);
    if (!session || session.status === 'exited' || session.projectId !== projectId) return null;
    const decide = deps.decider();
    if (!decide) return null;
    const call = parseNativeToolHookEvent(session.id, body);
    if (!call) return null;
    if (!nativeToolPolicyInputFits(call.input)) return { decision: 'deny', reason: NATIVE_TOOL_INPUT_TOO_LARGE };
    if (deps.seatDeny) {
      let seatDecision: { reason: string } | null;
      try {
        seatDecision = deps.seatDeny(session, call);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'unknown error';
        deps.log?.(`seat deny check failed for session ${session.id.slice(0, 8)}: ${message.slice(0, 200)}`);
        seatDecision = { reason: 'the Squad seat persona denies could not be checked' };
      }
      if (seatDecision) return { decision: 'deny', reason: seatDecision.reason };
    }
    let reply: unknown;
    try {
      reply = await decide({
        invocationId: call.invocationId,
        sessionId: session.id,
        ...(session.threadId ? { threadId: session.threadId } : {}),
        projectId: session.projectId,
        profile: session.profile,
        toolName: call.toolName,
        input: call.input
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      deps.log?.(`decision failed for session ${session.id.slice(0, 8)}: ${message.slice(0, 200)}`);
      return null;
    }
    const decision = NativeToolPolicyDecisionSchema.safeParse(reply);
    if (!decision.success) {
      deps.log?.(`invalid decision for session ${session.id.slice(0, 8)}`);
      return null;
    }
    // The relays match on a non-empty reason, so an allow keeps a fixed one.
    if (decision.data.action === 'deny') return { decision: 'deny', reason: decision.data.reason };
    deps.onAllowed?.(call.invocationId);
    return { decision: 'allow', reason: 'allowed' };
  };
}
