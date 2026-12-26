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
  // #861: write methods report the SDK error code instead of throwing so the E2E can assert it.
  const attempt = async (run: () => Promise<unknown>) => {
    try { return { ok: true, value: await run() }; } catch (error) {
      return { ok: false, code: (error as { code?: string }).code ?? 'ERROR', message: (error as Error).message };
    }
  };
  zcc.rpc.method('insertText', (input) => {
    const { id, text, projectId } = input as { id: string; text: string; projectId: string };
    return attempt(() => zcc.sdk.cliAgents.insertText(id, text, { projectId }));
  });
  zcc.rpc.method('submitText', (input) => {
    const { id, text, projectId } = input as { id: string; text: string; projectId: string };
    return attempt(() => zcc.sdk.cliAgents.submitText(id, text, { projectId }));
  });
  zcc.rpc.method('events', () => ({ events, errors }));
  zcc.rpc.method('dispose', async () => { const s = sub; sub = null; await s?.dispose(); return { ok: true }; });
  zcc.onDispose(async () => { await sub?.dispose(); });
}
