import type { CliAgentRecord, CliAgentState } from '@zana-ai/zcc-plugin-sdk/server';
import type { CliAgentFanout } from './cli-agent-fanout.js';
import type { CliAgentStateCache, CliAgentStateChange } from './cli-agent-state-cache.js';
import { CLI_AGENT_STATE_CACHE_CAP } from './cli-agent-state-cache.js';
import type { CliAgentEventDraft } from './cli-agent-event-types.js';

type HubType = 'shared:changed' | 'terminals:updated' | 'terminals:exit';

export interface CliAgentFeedDeps {
  hub: { subscribe(type: HubType, listener: (payload: unknown) => void): () => void };
  cache: CliAgentStateCache;
  fanout: CliAgentFanout;
  /** Build a record from a public terminal session (the one shared record builder). Null for non-agents. */
  recordOf(session: Record<string, unknown>): CliAgentRecord | null;
  /** Re-read one agent when an event carries only its id (remote hosts). */
  lookup(id: string): Promise<CliAgentRecord | null>;
  cap?: number;
}

const isSession = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string'
    && typeof (value as { projectId?: unknown }).projectId === 'string';

/**
 * Turns hub terminal events and cache edges into plugin events. One hub subscription set per
 * process, held only while a listener exists; each body only enqueues and never throws.
 */
export function createCliAgentFeed(deps: CliAgentFeedDeps) {
  const cap = deps.cap ?? CLI_AGENT_STATE_CACHE_CAP;
  const last = new Map<string, CliAgentRecord>();
  let releases: Array<() => void> = [];
  let active = false;

  const remember = (record: CliAgentRecord) => {
    last.delete(record.id);
    last.set(record.id, record);
    while (last.size > cap) last.delete(last.keys().next().value as string);
  };
  const same = (a: CliAgentRecord, b: CliAgentRecord) => JSON.stringify(a) === JSON.stringify(b);

  function publishRecord(next: CliAgentRecord, previousState?: CliAgentState): void {
    const prev = last.get(next.id);
    // `exited` is terminal for an id: nothing after it is delivered.
    if (prev?.status === 'exited') return;
    // A lookup that resolves after the exit must not resurrect the id.
    if (next.status !== 'exited' && deps.cache.isExited(next.id)) return;
    let draft: CliAgentEventDraft;
    if (!prev) draft = { type: next.status === 'exited' ? 'exited' : 'created', agent: next };
    else if (next.status === 'exited') draft = { type: 'exited', agent: next };
    else if (prev.state !== next.state) draft = { type: 'state', agent: next, previousState: previousState ?? prev.state };
    else if (prev.providerSessionId !== next.providerSessionId || prev.providerSessionIdState !== next.providerSessionIdState) {
      draft = { type: 'providerSessionId', agent: next };
    } else if (!same(prev, next)) draft = { type: 'updated', agent: next };
    else return;
    if (next.status === 'exited') deps.cache.markExited(next.id);
    remember(next);
    deps.fanout.publish(draft);
  }

  function onSession(session: Record<string, unknown>): void {
    const record = deps.recordOf(session);
    if (record) publishRecord(record);
  }
  function onExit(id: string, code: unknown): void {
    const prev = last.get(id);
    deps.cache.markExited(id);
    if (!prev || prev.status === 'exited') return;
    const exitCode = typeof code === 'number' && Number.isFinite(code) ? code : prev.exitCode;
    const { state: _state, ...rest } = prev;
    publishRecord({ ...rest, status: 'exited', ...(exitCode !== undefined ? { exitCode } : {}) });
  }
  function onStateChange(change: CliAgentStateChange): void {
    const prev = last.get(change.id);
    if (!prev || prev.status === 'exited') return;
    publishRecord({ ...prev, state: change.state, stateSource: 'tracked' }, change.previousState);
  }

  const guarded = (fn: () => void) => { try { fn(); } catch { /* Best effort: never throw into the hub. */ } };

  function start(): void {
    if (active) return;
    active = true;
    releases = [
      deps.hub.subscribe('shared:changed', (payload) => guarded(() => {
        const { channel, args } = (payload ?? {}) as { channel?: unknown; args?: unknown };
        if (!Array.isArray(args)) return;
        if (channel === 'terminals:onUpdated' && isSession(args[0])) onSession(args[0]);
        else if (channel === 'terminals:onExit' && typeof args[0] === 'string') onExit(args[0], args[1]);
      })),
      deps.hub.subscribe('terminals:updated', (payload) => guarded(() => {
        if (isSession(payload)) { onSession(payload); return; }
        const id = (payload as { sessionId?: unknown } | null)?.sessionId;
        if (typeof id !== 'string') return;
        void deps.lookup(id).then(record => { if (record && active) publishRecord(record); }).catch(() => undefined);
      })),
      deps.hub.subscribe('terminals:exit', (payload) => guarded(() => {
        const { sessionId, code } = (payload ?? {}) as { sessionId?: unknown; code?: unknown };
        if (typeof sessionId === 'string') onExit(sessionId, code);
      })),
      deps.cache.onChange(change => guarded(() => onStateChange(change)))
    ];
  }
  function stop(): void {
    if (!active) return;
    active = false;
    for (const release of releases) release();
    releases = [];
    last.clear();
  }

  deps.fanout.onSizeChange(size => { if (size > 0) start(); else stop(); });

  return {
    /** Learn the agents a new subscriber's snapshot contained so later edges diff against them. */
    prime(records: CliAgentRecord[]): void {
      for (const record of records) if (!last.has(record.id)) remember(record);
    },
    isActive: () => active,
    dispose(): void { stop(); }
  };
}

export type CliAgentFeed = ReturnType<typeof createCliAgentFeed>;
