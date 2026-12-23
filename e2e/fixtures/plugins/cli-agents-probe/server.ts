import type { CliAgentEvent, ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';

/** Test-only. Records `sdk.cliAgents` events so the E2E can assert snapshot-then-deltas over a real desktop. */
export default function plugin(zcc: ZccPluginApi) {
  const events: CliAgentEvent[] = [];
  const errors: string[] = [];
  let sub: { dispose(): void | Promise<void> } | null = null;
  zcc.rpc.method('list', async (input) => zcc.sdk.cliAgents.list(input as { projectId?: string } | undefined));
  zcc.rpc.method('get', async (input) => zcc.sdk.cliAgents.get((input as { id: string }).id));
  zcc.rpc.method('subscribe', async (input) => {
    await sub?.dispose();
    sub = null;
    events.length = 0;
    sub = await zcc.sdk.cliAgents.subscribe({
      projectId: (input as { projectId?: string } | undefined)?.projectId,
      onEvent: (event) => { events.push(event); },
      onError: (error) => { errors.push(error.message); }
    });
    return { ok: true };
  });
  zcc.rpc.method('events', () => ({ events, errors }));
  zcc.rpc.method('dispose', async () => { const s = sub; sub = null; await s?.dispose(); return { ok: true }; });
  zcc.onDispose(async () => { await sub?.dispose(); });
}
