import type { CodexInferenceCompleteResult, CodexVoiceStatusResult } from '@zana-ai/zcc-contracts/host-rpc';
import { LlmCodexRequestSchema, type LlmCodexResult } from '@zana-ai/zcc-contracts/llm-codex';
import { getPrimaryHost } from '@zana-ai/zcc-db';
import type { CodexPromptClient } from '@zana-ai/zcc-llm';
import type { ProductHttpContext } from '../../http/product-context.js';

type LocalHostContext = Pick<ProductHttpContext, 'db' | 'hostHub'>;

/** A keyring read is not interrupted at the prompt's deadline, so the host can answer this much later. */
const RPC_MARGIN_MS = 25_000;
const STATUS_TIMEOUT_MS = 3_000;
const NO_LOGIN_MESSAGE = 'No Codex login found on this computer. Run `codex login`, then try again.';
const OUTPUT_SCHEMA = {
  type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false
};

/** Only this computer's host: background text must not go to a remote machine's Codex account. */
function connectedPrimaryHost(ctx: LocalHostContext): string | null {
  const id = getPrimaryHost(ctx.db)?.id;
  return id && ctx.hostHub.connectedHostIds().includes(id) ? id : null;
}

/** Background prompts on the Codex login. `credentialSource: 'login'` rules out the host's OPENAI_API_KEY. */
export function createCodexPromptClient(ctx: LocalHostContext): CodexPromptClient {
  return {
    async complete({ model, instructions, prompt, timeoutMs }) {
      const hostId = connectedPrimaryHost(ctx);
      if (!hostId) throw new Error('Codex is unavailable: this computer is not connected');
      const result = await ctx.hostHub.callHostOnlineRpc<CodexInferenceCompleteResult>({
        hostId,
        timeoutMs: timeoutMs + RPC_MARGIN_MS,
        command: {
          type: 'codex.inference.complete', model, reasoningEffort: 'none', credentialSource: 'login',
          instructions, prompt, outputSchema: OUTPUT_SCHEMA, timeoutMs
        }
      }).catch((error: unknown) => {
        // The host's own message for this code talks about voice input.
        if ((error as { code?: unknown } | null)?.code === 'codex_auth_missing') throw new Error(NO_LOGIN_MESSAGE);
        throw error;
      });
      if (typeof result.value.text !== 'string') throw new Error('Codex returned an invalid response');
      return result.value.text;
    },
    async status() {
      const hostId = connectedPrimaryHost(ctx);
      if (!hostId) return { available: false, reason: 'host-offline' };
      try {
        const { state } = await ctx.hostHub.callHostOnlineRpc<CodexVoiceStatusResult>({
          hostId, timeoutMs: STATUS_TIMEOUT_MS, command: { type: 'codex.voice.status', credentialSource: 'login' }
        });
        if (state === 'missing') return { available: false, reason: 'no-login' };
        return state === 'ready' ? { available: true } : { available: true, reason: 'unverified' };
      } catch (error) {
        console.warn(`[llm] codex status check on the host failed: ${error instanceof Error ? error.message : String(error)}`);
        return { available: false, reason: 'host-offline' };
      }
    }
  };
}

/** Serves desktop main, whose own process has no connection to the host. */
export async function llmCodexOperation(ctx: LocalHostContext, raw: unknown): Promise<LlmCodexResult> {
  const request = LlmCodexRequestSchema.parse(raw);
  const client = createCodexPromptClient(ctx);
  if (request.action === 'status') return { action: 'status', ...(await client.status()) } as LlmCodexResult;
  const { action, ...completion } = request;
  return { action, text: await client.complete(completion) };
}
