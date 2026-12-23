import type { CliAgentEvent, CliAgentRecord, PluginSdkCliAgents } from "../server.js";

/** Drives `zcc.sdk.cliAgents` in a fake host: seed records, then emit deltas to live subscribers. */
export interface FakeCliAgentsHarness {
  /** Replace the records `list`, `get` and the next subscription's snapshot read. */
  setAgents(agents: CliAgentRecord[]): void;
  /** Deliver one event to every matching live subscriber (`seq` is stamped when omitted). */
  emit(event: Omit<CliAgentEvent, "seq"> & { seq?: number }): void;
  /** Subscriptions currently live. */
  readonly listenerCount: number;
}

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

  const api: PluginSdkCliAgents = {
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
    },
  };
}
