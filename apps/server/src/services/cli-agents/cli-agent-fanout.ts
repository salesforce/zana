import type { CliAgentEvent, CliAgentRecord } from '@zana-ai/zcc-plugin-sdk/server';
import type { CliAgentEventDraft } from './cli-agent-event-types.js';

export const CLI_AGENT_MAX_LISTENERS_PER_PLUGIN = 32;
export const CLI_AGENT_MAX_LISTENERS_GLOBAL = 256;
export const CLI_AGENT_LISTENER_QUEUE_MAX = 200;

export interface CliAgentListenerOptions {
  pluginId: string;
  projectId?: string;
  onEvent(event: CliAgentEvent): void | Promise<void>;
  onError(error: Error): void;
}

export interface CliAgentListenerHandle {
  /** Queue the initial snapshot ahead of any delta and open delivery. */
  begin(snapshots: CliAgentRecord[]): void;
  /** Open delivery without a snapshot (the read failed); the error is reported by the caller. */
  fail(error: Error): void;
  dispose(): void;
}

interface Listener extends CliAgentListenerOptions {
  queue: CliAgentEventDraft[];
  ready: boolean;
  disposed: boolean;
  draining: boolean;
  dropped: number;
}

/**
 * Process-wide listener fan-out. Each listener has its own bounded queue (drop-oldest) drained
 * independently, so a slow or throwing listener never blocks another or the hub. `seq` is stamped at
 * delivery from one counter, so it is monotonic per listener and only orders delivery in this process.
 */
export function createCliAgentFanout(limits: { perPlugin?: number; global?: number; queue?: number } = {}) {
  const perPlugin = limits.perPlugin ?? CLI_AGENT_MAX_LISTENERS_PER_PLUGIN;
  const global = limits.global ?? CLI_AGENT_MAX_LISTENERS_GLOBAL;
  const queueMax = limits.queue ?? CLI_AGENT_LISTENER_QUEUE_MAX;
  const listeners = new Set<Listener>();
  const counts = new Map<string, number>();
  let seq = 0;
  let onChange: ((size: number) => void) | undefined;

  const safeError = (listener: Listener, error: Error) => {
    try { listener.onError(error); } catch { /* A throwing onError is isolated. */ }
  };
  const matches = (listener: Listener, projectId: string) => !listener.projectId || listener.projectId === projectId;

  async function drain(listener: Listener): Promise<void> {
    if (listener.draining) return;
    listener.draining = true;
    try {
      // Yield first: delivery never runs inside the hub emit that produced the event.
      await Promise.resolve();
      while (!listener.disposed && listener.ready) {
        if (listener.dropped > 0) {
          const dropped = listener.dropped;
          listener.dropped = 0;
          safeError(listener, new Error(`events dropped (${dropped})`));
          continue;
        }
        const draft = listener.queue.shift();
        if (!draft) break;
        const event: CliAgentEvent = { ...draft, agent: structuredClone(draft.agent), seq: ++seq };
        try { await listener.onEvent(event); } catch (error) {
          safeError(listener, error instanceof Error ? error : new Error(String(error)));
        }
      }
    } finally { listener.draining = false; }
  }

  function enqueue(listener: Listener, draft: CliAgentEventDraft): void {
    listener.queue.push(draft);
    while (listener.queue.length > queueMax) { listener.queue.shift(); listener.dropped++; }
  }

  function release(listener: Listener): void {
    if (!listeners.delete(listener)) return;
    const next = (counts.get(listener.pluginId) ?? 1) - 1;
    if (next <= 0) counts.delete(listener.pluginId); else counts.set(listener.pluginId, next);
    onChange?.(listeners.size);
  }

  return {
    /** Register a listener; it stays closed (events queue) until `begin` or `fail`. Throws past a cap. */
    attach(options: CliAgentListenerOptions): CliAgentListenerHandle {
      if ((counts.get(options.pluginId) ?? 0) >= perPlugin) {
        throw new Error(`cliAgents.subscribe: at most ${perPlugin} subscriptions per plugin`);
      }
      if (listeners.size >= global) throw new Error(`cliAgents.subscribe: the server is at its ${global} subscription limit`);
      const listener: Listener = { ...options, queue: [], ready: false, disposed: false, draining: false, dropped: 0 };
      listeners.add(listener);
      counts.set(listener.pluginId, (counts.get(listener.pluginId) ?? 0) + 1);
      onChange?.(listeners.size);
      const open = () => { listener.ready = true; void drain(listener); };
      return {
        begin(snapshots) {
          if (listener.disposed || listener.ready) return;
          const initial = snapshots.filter(agent => matches(listener, agent.projectId))
            .map((agent): CliAgentEventDraft => ({ type: 'snapshot', agent }));
          // Snapshots go ahead of every delta already queued while they were being read.
          listener.queue = [...initial, ...listener.queue];
          while (listener.queue.length > queueMax) { listener.queue.shift(); listener.dropped++; }
          open();
        },
        fail(error) {
          if (listener.disposed || listener.ready) return;
          safeError(listener, error);
          open();
        },
        dispose() {
          listener.disposed = true;
          listener.queue.length = 0;
          release(listener);
        }
      };
    },
    /** Fan one change out to every matching listener. Never throws. */
    publish(draft: CliAgentEventDraft): void {
      for (const listener of [...listeners]) {
        if (listener.disposed || !matches(listener, draft.agent.projectId)) continue;
        enqueue(listener, draft);
        if (listener.ready) void drain(listener);
      }
    },
    size: () => listeners.size,
    countFor: (pluginId: string) => counts.get(pluginId) ?? 0,
    /** Notified on every attach/release; the feed uses it to hold the hub subscription only while needed. */
    onSizeChange(callback: (size: number) => void): void { onChange = callback; },
    dispose(): void {
      for (const listener of [...listeners]) { listener.disposed = true; listener.queue.length = 0; }
      listeners.clear(); counts.clear();
      onChange?.(0);
    }
  };
}

export type CliAgentFanout = ReturnType<typeof createCliAgentFanout>;
