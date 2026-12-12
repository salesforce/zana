import { z } from 'zod';
import { ClaudeCliProvider } from '@zana-ai/zcc-llm';
import { getPrimaryHost } from '@zana-ai/zcc-db';
import type { CodexInferenceCompleteResult } from '@zana-ai/zcc-contracts/host-rpc';
import type { ProductHttpContext } from '../http/product-context.js';

export const assistantModels = ['haiku', 'gpt-5.4-mini'] as const;
const input = z
  .object({
    model: z.enum(assistantModels).optional(),
    instructions: z.string().min(1).max(12_000),
    prompt: z.string().min(1).max(60_000),
    signal: z
      .custom<AbortSignal>(
        (v) =>
          v === undefined ||
          (typeof v === 'object' &&
            v !== null &&
            typeof (v as AbortSignal).throwIfAborted === 'function')
      )
      .optional()
  })
  .strict();
const active = new WeakMap<ProductHttpContext, number>();

async function completeMini(ctx: ProductHttpContext, args: z.infer<typeof input>) {
  const host = getPrimaryHost(ctx.db);
  if (!host) throw new Error('Assistant requires a primary machine');
  const model = 'gpt-5.4-mini';
  const result = await ctx.hostHub.callHostOnlineRpc<CodexInferenceCompleteResult>({
    hostId: host.id,
    timeoutMs: 30_000,
    command: {
      type: 'codex.inference.complete', model, reasoningEffort: 'none', timeoutMs: 30_000,
      prompt: `${args.instructions}\nPut the requested answer in the JSON field "text".\nInput:\n${args.prompt}`,
      outputSchema: {
        type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false
      }
    }
  }).catch(() => { throw new Error('Assistant inference is unavailable; check the primary machine and Codex login'); });
  args.signal?.throwIfAborted();
  const text = result.value.text;
  if (result.model !== model || typeof text !== 'string' || !text.trim() || text.length > 6000)
    throw new Error('Invalid assistant response');
  return { text };
}

/** A text-only helper, never a Project worker or a bearer of execution grants. */
export async function completePluginAssistant(
  ctx: ProductHttpContext,
  value: z.infer<typeof input>
): Promise<{ text: string }> {
  const args = input.parse(value);
  args.signal?.throwIfAborted();
  if ((active.get(ctx) || 0) >= 2) throw new Error('Assistant is busy; try again shortly');
  active.set(ctx, (active.get(ctx) || 0) + 1);
  try {
    if (args.model === 'gpt-5.4-mini') return await completeMini(ctx, args);
    const config = ctx.config.getConfig();
    const result = await new ClaudeCliProvider(
      config.harnesses?.byId?.claude?.binary || config.claudeBinary || 'claude'
    ).run({
      system: args.instructions,
      user: args.prompt,
      model: 'haiku',
      timeoutMs: 30_000,
      maxOutputChars: 6000,
      signal: args.signal
    });
    args.signal?.throwIfAborted();
    if (!result.ok || !result.text.trim())
      throw new Error('Assistant inference is unavailable; check the configured Claude login');
    return { text: result.text.slice(0, 6000) };
  } finally {
    active.set(ctx, (active.get(ctx) || 1) - 1);
  }
}
