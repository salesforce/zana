import type { CliAgentEvent, ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';

/** Test-only. Records `sdk.cliAgents` events so the E2E can assert snapshot-then-deltas over a real desktop. */
export default function plugin(zcc: ZccPluginApi) {
  const events: CliAgentEvent[] = [];
  const errors: string[] = [];
  let sub: { dispose(): void } | null = null;
  zcc.rpc.method('list', async (input) => zcc.sdk.cliAgents.list(input as { projectId?: string } | undefined));
  zcc.rpc.method('get', async (input) => zcc.sdk.cliAgents.get((input as { id: string }).id));
  zcc.rpc.method('subscribe', (input) => {
    sub?.dispose();
    events.length = 0;
    sub = zcc.sdk.cliAgents.subscribe({
      projectId: (input as { projectId?: string } | undefined)?.projectId,
      onEvent: (event) => { events.push(event); },
      onError: (error) => { errors.push(error.message); }
    });
    return { ok: true };
  });
  zcc.rpc.method('events', () => ({ events, errors }));
  zcc.rpc.method('dispose', () => { sub?.dispose(); sub = null; return { ok: true }; });
  zcc.onDispose(() => sub?.dispose());
}
