/**
 * Plugin-layer rate limits for `sdk.cliAgents.insertText/submitText` (#861 plan check 7). Consistency and
 * accident guards, not a sandbox: they bound a buggy plugin (a dictation loop, a retry storm), not a hostile one.
 *
 * Sliding 60 s windows over an injected clock, so tests need no timers and the module owns none. Keys expire
 * lazily: a window empties 60 s after its last call and is deleted on the next access (or on {@link
 * CliAgentWriteLimiter.dropSession} / {@link CliAgentWriteLimiter.clearPlugin}). State lives in a module-level
 * registry keyed by plugin id, so it survives a plugin worker restart and is released on uninstall/disable.
 */
export const INSERT_PER_SESSION_PER_MIN = 30;
export const INSERT_PER_PLUGIN_PER_MIN = 120;
export const SUBMIT_PER_PLUGIN_PER_MIN = 5;
export const CLI_AGENT_WRITE_WINDOW_MS = 60_000;
/** Retry hint when a second sheet is requested while one is open. */
export const SHEET_BUSY_RETRY_MS = 2_000;

export type CliAgentWriteLimitResult =
  | { ok: true; release(): void; /** Submit only: close the open-sheet slot but keep the per-minute charge. */ settle(): void }
  | { ok: false; code: 'RATE_LIMITED' | 'APPROVAL_BUSY'; retryAfterMs: number };

interface PluginState {
  insertGlobal: number[];
  insertBySession: Map<string, number[]>;
  submit: number[];
  openSheets: number;
}

export interface CliAgentWriteLimiter {
  /** Reserve one insert slot (plugin+session window and the plugin-wide window). `release()` refunds it. A reservation only touches the state it charged: after `clearPlugin` its release/settle are no-ops. */
  acquireInsert(pluginId: string, sessionId: string): CliAgentWriteLimitResult;
  /** Reserve one submit slot: one open sheet per plugin and {@link SUBMIT_PER_PLUGIN_PER_MIN} per minute. `release()` refunds the charge and closes the sheet slot; `settle()` only closes the slot. */
  acquireSubmit(pluginId: string): CliAgentWriteLimitResult;
  /** Forget a session's insert window (the session exited). */
  dropSession(sessionId: string): void;
  /** Forget everything for a plugin (uninstall/disable). */
  clearPlugin(pluginId: string): void;
  /** Number of plugin states and session keys held; for leak tests. */
  size(): { plugins: number; sessions: number };
}

function prune(stamps: number[], now: number): void {
  const cutoff = now - CLI_AGENT_WRITE_WINDOW_MS;
  while (stamps.length > 0 && stamps[0]! <= cutoff) stamps.shift();
}

function retryAfter(stamps: number[], now: number, max: number): number {
  // The window frees a slot when the (length - max + 1)-th oldest stamp ages out.
  const blocking = stamps[stamps.length - max]!;
  return Math.max(1, blocking + CLI_AGENT_WRITE_WINDOW_MS - now);
}

export function createCliAgentWriteLimiter(now: () => number = Date.now): CliAgentWriteLimiter {
  const plugins = new Map<string, PluginState>();
  const stateOf = (pluginId: string): PluginState => {
    let state = plugins.get(pluginId);
    if (!state) {
      state = { insertGlobal: [], insertBySession: new Map(), submit: [], openSheets: 0 };
      plugins.set(pluginId, state);
    }
    return state;
  };
  const collect = (pluginId: string, state: PluginState): void => {
    if (state.insertGlobal.length === 0 && state.insertBySession.size === 0 && state.submit.length === 0 && state.openSheets === 0) plugins.delete(pluginId);
  };
  const sweep = (state: PluginState, t: number): void => {
    prune(state.insertGlobal, t);
    prune(state.submit, t);
    for (const [key, stamps] of state.insertBySession) {
      prune(stamps, t);
      if (stamps.length === 0) state.insertBySession.delete(key);
    }
  };
  const remove = (stamps: number[] | undefined, stamp: number): void => {
    if (!stamps) return;
    const i = stamps.lastIndexOf(stamp);
    if (i >= 0) stamps.splice(i, 1);
  };

  return {
    acquireInsert(pluginId, sessionId) {
      const t = now();
      const state = stateOf(pluginId);
      sweep(state, t);
      const session = state.insertBySession.get(sessionId) ?? [];
      let result: CliAgentWriteLimitResult;
      if (session.length >= INSERT_PER_SESSION_PER_MIN) {
        result = { ok: false, code: 'RATE_LIMITED', retryAfterMs: retryAfter(session, t, INSERT_PER_SESSION_PER_MIN) };
      } else if (state.insertGlobal.length >= INSERT_PER_PLUGIN_PER_MIN) {
        result = { ok: false, code: 'RATE_LIMITED', retryAfterMs: retryAfter(state.insertGlobal, t, INSERT_PER_PLUGIN_PER_MIN) };
      } else {
        session.push(t);
        state.insertBySession.set(sessionId, session);
        state.insertGlobal.push(t);
        let released = false;
        result = {
          ok: true,
          release() {
            if (released) return;
            released = true;
            const current = plugins.get(pluginId);
            if (!current || current !== state) return;
            remove(current.insertBySession.get(sessionId), t);
            remove(current.insertGlobal, t);
            if (current.insertBySession.get(sessionId)?.length === 0) current.insertBySession.delete(sessionId);
            collect(pluginId, current);
          },
          settle() { /* insert holds no sheet slot */ }
        };
      }
      collect(pluginId, state);
      return result;
    },
    acquireSubmit(pluginId) {
      const t = now();
      const state = stateOf(pluginId);
      sweep(state, t);
      let result: CliAgentWriteLimitResult;
      if (state.openSheets > 0) {
        result = { ok: false, code: 'APPROVAL_BUSY', retryAfterMs: SHEET_BUSY_RETRY_MS };
      } else if (state.submit.length >= SUBMIT_PER_PLUGIN_PER_MIN) {
        result = { ok: false, code: 'RATE_LIMITED', retryAfterMs: retryAfter(state.submit, t, SUBMIT_PER_PLUGIN_PER_MIN) };
      } else {
        state.submit.push(t);
        state.openSheets += 1;
        let slotOpen = true;
        let refunded = false;
        const closeSlot = (): void => {
          if (!slotOpen) return;
          slotOpen = false;
          const current = plugins.get(pluginId);
          if (current === state) current.openSheets = Math.max(0, current.openSheets - 1);
        };
        result = {
          ok: true,
          release() {
            if (refunded) return;
            refunded = true;
            closeSlot();
            const current = plugins.get(pluginId);
            if (current === state) { remove(current.submit, t); collect(pluginId, current); }
          },
          settle() {
            closeSlot();
            const current = plugins.get(pluginId);
            if (current === state) collect(pluginId, current);
          }
        };
      }
      collect(pluginId, state);
      return result;
    },
    dropSession(sessionId) {
      for (const [pluginId, state] of plugins) {
        state.insertBySession.delete(sessionId);
        collect(pluginId, state);
      }
    },
    clearPlugin(pluginId) {
      plugins.delete(pluginId);
    },
    size() {
      let sessions = 0;
      for (const state of plugins.values()) sessions += state.insertBySession.size;
      return { plugins: plugins.size, sessions };
    }
  };
}

/** Process-wide limiter used by `createPluginApi`; keyed by plugin id so it outlives a worker restart. */
export const cliAgentWriteLimiter: CliAgentWriteLimiter = createCliAgentWriteLimiter();
