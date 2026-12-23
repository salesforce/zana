import type { PluginSdkCliAgents } from '@zana-ai/zcc-plugin-sdk/server';
import type { ProductHttpContext } from '../http/product-context.js';
import { CLI_AGENT_LIST_MAX, getPluginCliAgent, listPluginCliAgents } from '../services/cli-agents/cli-agent-records.js';

export interface PluginCliAgentsDeps {
  pluginId: string;
  /** Throws when the plugin generation is stale. */
  assertLive(): void;
  isStale(): boolean;
  context(): ProductHttpContext;
  /** Register a disposer for plugin unload; returns a function that unregisters it. */
  addDisposeHook(hook: () => void): () => void;
}

/**
 * `sdk.cliAgents`: ungated, read-only and global-read (like `sdk.threads`/`sdk.hosts`). Reads go through
 * the same record builder as `GET /api/v1/cli-agents`.
 */
export function createPluginCliAgents(deps: PluginCliAgentsDeps): PluginSdkCliAgents {
  return {
    async list(args) {
      deps.assertLive();
      args?.signal?.throwIfAborted();
      const records = await listPluginCliAgents(deps.context(), { projectId: args?.projectId, limit: args?.limit });
      deps.assertLive();
      args?.signal?.throwIfAborted();
      return records;
    },
    async get(id, args) {
      deps.assertLive();
      args?.signal?.throwIfAborted();
      const record = await getPluginCliAgent(deps.context(), id);
      deps.assertLive();
      args?.signal?.throwIfAborted();
      return record;
    },
    subscribe(args) {
      deps.assertLive();
      if (typeof args?.onEvent !== 'function' || typeof args.onError !== 'function') {
        throw new Error('cliAgents.subscribe requires onEvent and onError callbacks');
      }
      if (args.projectId !== undefined && typeof args.projectId !== 'string') throw new Error('cliAgents.subscribe projectId must be a string');
      const ctx = deps.context();
      const { onEvent, onError } = args;
      const handle = ctx.cliAgentFanout.attach({
        pluginId: deps.pluginId,
        projectId: args.projectId,
        onEvent: (event) => { if (!deps.isStale()) return onEvent(event); },
        onError: (error) => { if (!deps.isStale()) onError(error); }
      });
      let disposed = false;
      const unregister = deps.addDisposeHook(() => dispose());
      function dispose(): void {
        if (disposed) return;
        disposed = true;
        handle.dispose();
        unregister();
      }
      // The listener is attached (and the feed live) before the read, so no edge falls between them.
      void listPluginCliAgents(ctx, { projectId: args.projectId, limit: CLI_AGENT_LIST_MAX }).then(
        (records) => {
          if (disposed || deps.isStale()) return;
          ctx.cliAgentFeed.prime(records);
          handle.begin(records);
        },
        (error) => {
          if (disposed || deps.isStale()) return;
          handle.fail(error instanceof Error ? error : new Error(String(error)));
        }
      );
      return { dispose };
    }
  };
}
