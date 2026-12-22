import { AGENT_STATUS_SEED_MARKER } from '@zana-ai/zcc-contracts/runtime';
import type { AgentState } from '@zana-ai/zcc-domain/product';

export const AGENT_STATUS_SEED_CHUNK = 500;

export interface AgentStatusReseedDeps {
  /** The tracker: current debounced state per session, and the last emitted seq. */
  agentStatus: { snapshot(): Array<[string, AgentState]>; readonly headSeq: number };
  /** Same product-event channel the live edges use (`terminals:onAgentStatus`). */
  publish(channel: string, args: unknown[]): Promise<void>;
  /** The state the desktop would show (remote resting states decay to `unknown`). */
  display?(sessionId: string, state: AgentState): AgentState;
  /** Only sessions that still exist are seeded. */
  isLive?(sessionId: string): boolean;
  onError?(error: unknown): void;
  chunkSize?: number;
}

/**
 * Re-publishes every tracked session's state in chunks of `[marker, headSeq, pairs]`. The server child
 * seeds its state cache from them and drops any edge at or below `headSeq` for a session it already
 * holds a newer value for. Called on server start and after a forwarder reset. Concurrent calls
 * coalesce into one pass; a failed publish is reported and the next reset retries.
 */
export function createAgentStatusReseeder(deps: AgentStatusReseedDeps) {
  const chunkSize = Math.max(1, deps.chunkSize ?? AGENT_STATUS_SEED_CHUNK);
  const channel = 'terminals:onAgentStatus';
  let running: Promise<number> | undefined;
  async function run(): Promise<number> {
    const headSeq = deps.agentStatus.headSeq;
    const pairs = deps.agentStatus.snapshot()
      .filter(([id]) => !deps.isLive || deps.isLive(id))
      .map(([id, state]) => [id, deps.display ? deps.display(id, state) : state] as [string, AgentState]);
    let sent = 0;
    for (let start = 0; start < pairs.length; start += chunkSize) {
      const chunk = pairs.slice(start, start + chunkSize);
      try { await deps.publish(channel, [AGENT_STATUS_SEED_MARKER, headSeq, chunk]); }
      catch (error) { deps.onError?.(error); return sent; }
      sent += chunk.length;
    }
    return sent;
  }
  return {
    /** Resolves with how many sessions were published. */
    reseed(): Promise<number> {
      running ??= run().finally(() => { running = undefined; });
      return running;
    }
  };
}
