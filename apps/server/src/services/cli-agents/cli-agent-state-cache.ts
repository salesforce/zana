import type { AgentState } from '@zana-ai/zcc-domain/product';

/** Agent-state cache fed by the hub's `terminals:onAgentStatus` channel. TerminalSession is untouched. */
export const CLI_AGENT_STATE_CACHE_CAP = 5000;
export const CLI_AGENT_TOMBSTONE_CAP = 1000;

export interface CliAgentStateEntry { state: AgentState; seq: number }
export interface CliAgentStateChange { id: string; state: AgentState; previousState?: AgentState }

const STATES = new Set<string>(['working', 'blocked', 'done', 'idle', 'unknown', 'waiting']);
export const isAgentState = (value: unknown): value is AgentState => typeof value === 'string' && STATES.has(value);

/**
 * Per-session `{state, seq}`. A delta older than what the cache holds is ignored, so a re-seed
 * snapshot (stamped with the tracker's head seq) can never overwrite a newer edge, and an exited
 * session stays dead: a bounded tombstone set rejects any late edge for it.
 */
export function createCliAgentStateCache(limits: { cap?: number; tombstones?: number } = {}) {
  const cap = limits.cap ?? CLI_AGENT_STATE_CACHE_CAP;
  const tombstoneCap = limits.tombstones ?? CLI_AGENT_TOMBSTONE_CAP;
  const entries = new Map<string, CliAgentStateEntry>();
  const tombstones = new Set<string>();
  const listeners = new Set<(change: CliAgentStateChange) => void>();
  let stale = true;

  const emit = (change: CliAgentStateChange) => {
    for (const listener of [...listeners]) {
      try { listener(change); } catch { /* A listener must not break the status feed. */ }
    }
  };
  const evictOldest = () => {
    while (entries.size > cap) {
      let oldestId: string | undefined, oldestSeq = Infinity;
      for (const [id, entry] of entries) if (entry.seq < oldestSeq) { oldestSeq = entry.seq; oldestId = id; }
      if (oldestId === undefined) return;
      entries.delete(oldestId);
    }
  };
  const set = (id: string, state: AgentState, seq: number): CliAgentStateChange | null => {
    if (!id || tombstones.has(id) || !isAgentState(state) || !Number.isFinite(seq)) return null;
    const current = entries.get(id);
    if (current && seq <= current.seq) return null;
    entries.set(id, { state, seq });
    evictOldest();
    return current && current.state === state ? null : { id, state, ...(current ? { previousState: current.state } : {}) };
  };

  return {
    /** One status edge (`terminals:onAgentStatus`). Returns true when the cached state changed. */
    applyStatus(id: string, state: unknown, seq: unknown): boolean {
      if (!isAgentState(state) || typeof seq !== 'number') return false;
      const change = set(id, state, seq);
      if (change) emit(change);
      return change !== null;
    },
    /** One re-seed chunk: `[id, state]` pairs read at tracker head `headSeq`. Newer cached edges win. */
    seed(headSeq: unknown, pairs: unknown): number {
      if (typeof headSeq !== 'number' || !Array.isArray(pairs)) return 0;
      let changed = 0;
      for (const pair of pairs) {
        if (!Array.isArray(pair) || typeof pair[0] !== 'string') continue;
        const change = set(pair[0], pair[1] as AgentState, headSeq);
        if (change) { changed++; emit(change); }
      }
      stale = false;
      return changed;
    },
    /** The forwarder lost events: treat the cache as stale until the next seed chunk lands. */
    markStale(): void { stale = true; },
    isStale: () => stale,
    /** Session exited (or vanished): evict and remember so a late edge cannot resurrect it. */
    markExited(id: string): void {
      entries.delete(id);
      tombstones.delete(id);
      tombstones.add(id);
      while (tombstones.size > tombstoneCap) tombstones.delete(tombstones.values().next().value as string);
    },
    isExited: (id: string) => tombstones.has(id),
    get: (id: string): CliAgentStateEntry | undefined => entries.get(id),
    size: () => entries.size,
    onChange(listener: (change: CliAgentStateChange) => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispose(): void { entries.clear(); tombstones.clear(); listeners.clear(); }
  };
}

export type CliAgentStateCache = ReturnType<typeof createCliAgentStateCache>;

/** Hub surface the cache listens on (the real `ProductHub` satisfies it). */
export interface CliAgentCacheHub {
  subscribe(type: 'shared:changed' | 'product:reset', listener: (payload: unknown) => void): () => void;
}

/**
 * Attach the cache to the hub once, at server start. Returns the release function; call it on shutdown.
 * `terminals:onExit` evicts through the same channel family main publishes everything on.
 */
export function attachCliAgentStateCache(hub: CliAgentCacheHub, cache: CliAgentStateCache): () => void {
  const offShared = hub.subscribe('shared:changed', (payload) => {
    try {
      const { channel, args } = (payload ?? {}) as { channel?: unknown; args?: unknown };
      if (!Array.isArray(args)) return;
      if (channel === 'terminals:onAgentStatus') cache.applyStatus(args[0] as string, args[1], args[2]);
      else if (channel === 'terminals:onExit' && typeof args[0] === 'string') cache.markExited(args[0]);
    } catch { /* Never throw into the hub. */ }
  });
  const offReset = hub.subscribe('product:reset', () => cache.markStale());
  return () => { offShared(); offReset(); };
}
