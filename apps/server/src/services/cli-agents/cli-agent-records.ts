import type { TerminalSession } from '@zana-ai/zcc-domain/product';
import type { CliAgentRecord } from '@zana-ai/zcc-plugin-sdk/server';
import { asControlResult, sessionToCliAgent } from '../../http/cli-agent-ops.js';
import { asSession, asSessionList, cliAgentRemoteLookup } from '../../http/cli-agents-api.js';
import type { ProductHttpContext } from '../../http/product-context.js';

export const CLI_AGENT_LIST_DEFAULT = 200;
export const CLI_AGENT_LIST_MAX = 1000;

/** Process lifecycle for plugins: `starting` until a pid exists, `exited` once finished. */
export function pluginCliAgentStatus(session: { status?: string; pid?: unknown }): CliAgentRecord['status'] {
  if (session.status === 'exited') return 'exited';
  return typeof session.pid === 'number' ? 'running' : 'starting';
}

/** The plugin record: the same builder as `GET /api/v1/cli-agents`, with the narrowed `status` and cached `state`. */
export function pluginCliAgentRecord(ctx: ProductHttpContext, session: TerminalSession | Record<string, unknown>, remote = cliAgentRemoteLookup(ctx)): CliAgentRecord {
  const typed = session as TerminalSession;
  const record = sessionToCliAgent(typed, pluginCliAgentStatus(typed), {
    remote: remote(typed),
    stateOf: (id) => ctx.cliAgentState?.get(id)?.state
  });
  return { ...record, status: pluginCliAgentStatus(typed) } as CliAgentRecord;
}

export function clampCliAgentLimit(limit: unknown): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 1) return CLI_AGENT_LIST_DEFAULT;
  return Math.min(Math.floor(limit), CLI_AGENT_LIST_MAX);
}

/** Newest first, exited agents included while the desktop retains them. Empty when no desktop is attached. */
export async function listPluginCliAgents(ctx: ProductHttpContext, args: { projectId?: string; limit?: unknown } = {}): Promise<CliAgentRecord[]> {
  if (!ctx.cliAgentOps) return [];
  const listed = asControlResult<unknown>(await ctx.cliAgentOps.list(args.projectId));
  if (!listed.ok) throw new Error(listed.message || 'CLI Agent list is unavailable');
  const remote = cliAgentRemoteLookup(ctx);
  return asSessionList(listed.value)
    .filter(session => !args.projectId || session.projectId === args.projectId)
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
    .slice(0, clampCliAgentLimit(args.limit))
    .map(session => pluginCliAgentRecord(ctx, session, remote));
}

export async function getPluginCliAgent(ctx: ProductHttpContext, id: string): Promise<CliAgentRecord | null> {
  if (!ctx.cliAgentOps || typeof id !== 'string' || !id) return null;
  const got = asControlResult<unknown>(await ctx.cliAgentOps.get(id));
  if (!got.ok) {
    if (got.code === 'NOT_FOUND' || got.code === 'unknown-session') return null;
    throw new Error(got.message || 'CLI Agent is unavailable');
  }
  const session = asSession(got.value);
  return session ? pluginCliAgentRecord(ctx, session) : null;
}
