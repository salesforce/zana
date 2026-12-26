import type { CliAgentEvent, CliAgentRecord, CliAgentWriteErrorCode, PluginSdkCliAgents } from "../server.js";
import { codePointLength, validatePromptText } from "../internal/prompt-text.js";

export interface FakeCliAgentWriteCall {
  id: string;
  text: string;
  projectId: string;
}

/** Drives `zcc.sdk.cliAgents` in a fake host: seed records, then emit deltas to live subscribers. */
export interface FakeCliAgentsHarness {
  /** Replace the records `list`, `get` and the next subscription's snapshot read. */
  setAgents(agents: CliAgentRecord[]): void;
  /** Deliver one event to every matching live subscriber (`seq` is stamped when omitted). */
  emit(event: Omit<CliAgentEvent, "seq"> & { seq?: number }): void;
  /** Subscriptions currently live. */
  readonly listenerCount: number;
  /** `insertText` calls that passed every check, in order. */
  readonly insertCalls: readonly FakeCliAgentWriteCall[];
  /** `submitText` calls that were approved and written, in order. */
  readonly submitCalls: readonly FakeCliAgentWriteCall[];
  /** Make the next `insertText`/`submitText` (after argument and permission checks) reject with this code once. */
  denyNext(code: CliAgentWriteErrorCode, details?: { retryAfterMs?: number; reason?: string }): void;
  /** What the user does with the approval sheet for every later `submitText`. Default `approve`. */
  answerApproval(answer: "approve" | "deny" | "timeout"): void;
  /** Mark the prompt as holding typed or inserted text (production `inputDirty`). `submitText` then rejects with DRAFT_PENDING. */
  setDirty(dirty: boolean, sessionId?: string): void;
  /**
   * Profiles whose sessions accept prompt writes (production `promptTextMenuAware`). Default: the profile
   * production supports today (Claude Code). Any other profile rejects AGENT_BUSY / `harness_unsupported`.
   */
  setPromptTextProfiles(profiles: string[]): void;
  /** Profiles that statically use bracketed paste (production `submitViaBracketedPaste`); only these accept a newline on insert. Default none. */
  setBracketedPasteProfiles(profiles: string[]): void;
  /** Which `zcc.cliAgents` tokens the fake plugin declares. Default both; an empty list tests the PERMISSION_DENIED path. */
  setGrants(grants: Array<"insert" | "submit">): void;
  /** What `canSubmit()` returns (false mimics web, mobile and headless). Default true. */
  setCanSubmit(value: boolean): void;
}

/** Seed data mirroring production's `promptTextMenuAware` providers; logic below only consults the configured set. */
const DEFAULT_PROMPT_TEXT_PROFILES = ["claude"];
const MAX_LISTENERS = 32;
const LIST_DEFAULT = 200;
const LIST_MAX = 1000;

type Subscribe = PluginSdkCliAgents["subscribe"];
type Listener = Parameters<Subscribe>[0];

export function createFakeCliAgents(assertLive: () => void, addDisposeHook: (hook: () => void) => void): {
  harness: FakeCliAgentsHarness;
  api: PluginSdkCliAgents;
} {
  let agents: CliAgentRecord[] = [];
  let seq = 0;
  const listeners = new Set<Listener>();
  const matches = (listener: Listener, agent: CliAgentRecord) =>
    listener.projectId === undefined || listener.projectId === agent.projectId;
  const report = (listener: Listener, error: unknown): void => {
    try {
      listener.onError(error instanceof Error ? error : new Error(String(error)));
    } catch { /* A throwing onError must not stop delivery to other subscribers. */ }
  };
  const deliver = (listener: Listener, event: CliAgentEvent): void => {
    try {
      void Promise.resolve(listener.onEvent(structuredClone(event))).catch((error) => report(listener, error));
    } catch (error) {
      report(listener, error);
    }
  };

  const insertCalls: FakeCliAgentWriteCall[] = [];
  const submitCalls: FakeCliAgentWriteCall[] = [];
  let denial: { code: CliAgentWriteErrorCode; details?: { retryAfterMs?: number; reason?: string } } | undefined;
  let approval: "approve" | "deny" | "timeout" = "approve";
  /** Per session id, like production's per-session `inputDirty`; absent means clean. */
  const dirtySessions = new Set<string>();
  let promptTextProfiles = new Set<string>(DEFAULT_PROMPT_TEXT_PROFILES);
  let bracketedProfiles = new Set<string>();
  let grants = new Set<"insert" | "submit">(["insert", "submit"]);
  let canSubmit = true;
  const fail = (code: CliAgentWriteErrorCode, message: string, extra: Record<string, unknown> = {}): never => {
    throw Object.assign(new Error(message), { name: "CliAgentWriteError", code }, extra);
  };
  /** Same order as production: permission, args, session and Project, then the real byte rules, then the scripted outcome. */
  const write = (mode: "insert" | "submit", id: unknown, text: unknown, args: unknown): FakeCliAgentWriteCall => {
    assertLive();
    const method = mode === "insert" ? "insertText" : "submitText";
    if (!grants.has(mode)) fail("PERMISSION_DENIED", `cliAgents.${method} denied: manifest does not declare zcc.cliAgents "${mode}"`);
    const projectId = (args as { projectId?: unknown } | undefined)?.projectId;
    if (typeof id !== "string" || !id) fail("BAD_ARGS", `cliAgents.${method} requires a session id`);
    if (typeof text !== "string") fail("BAD_ARGS", `cliAgents.${method} requires text to be a string`);
    if (typeof projectId !== "string" || !projectId) fail("BAD_ARGS", `cliAgents.${method} requires { projectId }`);
    const agent = agents.find((candidate) => candidate.id === id && candidate.projectId === projectId);
    if (!agent || agent.status === "exited") fail("NOT_FOUND", "No such CLI agent");
    const dirty = dirtySessions.has(agent!.id);
    const failure = validatePromptText(text, { mode, allowNewline: bracketedProfiles.has(agent!.profile), clean: !dirty });
    if (failure) {
      const { code, ...rest } = failure;
      fail(code as CliAgentWriteErrorCode, code === "TEXT_TOO_LONG" ? `Text is ${codePointLength(text as string)} characters; the limit is ${failure.max}` : "Text rejected", rest);
    }
    if (!promptTextProfiles.has(agent!.profile)) fail("AGENT_BUSY", `cliAgents.${method} rejected (AGENT_BUSY)`, { reason: "harness_unsupported" });
    if (denial) {
      const { code, details } = denial;
      denial = undefined;
      fail(code, `cliAgents.${method} rejected (${code})`, details ?? {});
    }
    return { id: id as string, text: text as string, projectId: projectId as string };
  };

  const api: PluginSdkCliAgents = {
    async insertText(id, text, args) {
      const call = write("insert", id, text, args);
      const draftWasPending = dirtySessions.has(call.id);
      dirtySessions.add(call.id);
      insertCalls.push(call);
      return { inserted: true, draftWasPending };
    },
    async submitText(id, text, args) {
      const call = write("submit", id, text, args);
      if (dirtySessions.has(call.id)) fail("DRAFT_PENDING", "The prompt holds text that is not sent yet");
      if (approval === "deny") fail("APPROVAL_DENIED", "The user declined");
      if (approval === "timeout") fail("APPROVAL_TIMEOUT", "The user did not answer in time");
      submitCalls.push(call);
      return { submitted: true };
    },
    canSubmit() {
      return canSubmit && grants.has("submit");
    },
    async list(args) {
      assertLive();
      args?.signal?.throwIfAborted();
      const limit = typeof args?.limit === "number" && args.limit >= 1 ? Math.min(Math.floor(args.limit), LIST_MAX) : LIST_DEFAULT;
      return structuredClone(
        agents
          .filter((agent) => args?.projectId === undefined || agent.projectId === args.projectId)
          .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
          .slice(0, limit),
      );
    },
    async get(id, args) {
      assertLive();
      args?.signal?.throwIfAborted();
      const found = agents.find((agent) => agent.id === id);
      return found ? structuredClone(found) : null;
    },
    subscribe(listener) {
      assertLive();
      if (typeof listener?.onEvent !== "function" || typeof listener.onError !== "function") {
        throw new Error("cliAgents.subscribe requires onEvent and onError callbacks");
      }
      if (listeners.size >= MAX_LISTENERS) {
        throw new Error(`cliAgents.subscribe: at most ${MAX_LISTENERS} subscriptions per plugin`);
      }
      listeners.add(listener);
      let disposed = false;
      const dispose = (): void => {
        disposed = true;
        listeners.delete(listener);
      };
      addDisposeHook(dispose);
      // Snapshot first, ahead of any later emit.
      for (const agent of agents) {
        if (matches(listener, agent)) deliver(listener, { type: "snapshot", agent, seq: ++seq });
      }
      return {
        dispose() {
          if (!disposed) dispose();
        },
      };
    },
  };

  return {
    api,
    harness: {
      setAgents(next) {
        agents = structuredClone(next);
      },
      emit(event) {
        const stamped: CliAgentEvent = { ...event, seq: event.seq ?? ++seq };
        const index = agents.findIndex((agent) => agent.id === stamped.agent.id);
        if (index >= 0) agents[index] = structuredClone(stamped.agent);
        else agents.push(structuredClone(stamped.agent));
        for (const listener of [...listeners]) {
          if (matches(listener, stamped.agent)) deliver(listener, stamped);
        }
      },
      get listenerCount() {
        return listeners.size;
      },
      get insertCalls() { return insertCalls; },
      get submitCalls() { return submitCalls; },
      denyNext(code, details) { denial = { code, details }; },
      answerApproval(answer) { approval = answer; },
      setDirty(value, sessionId) {
        if (sessionId === undefined) {
          // Compat: with no id, apply to every seeded session.
          for (const agent of agents) {
            if (value) dirtySessions.add(agent.id); else dirtySessions.delete(agent.id);
          }
        } else if (value) dirtySessions.add(sessionId);
        else dirtySessions.delete(sessionId);
      },
      setPromptTextProfiles(profiles) { promptTextProfiles = new Set(profiles); },
      setBracketedPasteProfiles(profiles) { bracketedProfiles = new Set(profiles); },
      setGrants(next) { grants = new Set(next); },
      setCanSubmit(value) { canSubmit = value; },
    },
  };
}
