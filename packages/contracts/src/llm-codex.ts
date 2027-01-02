import { z } from 'zod';

/** Desktop main → product server: run a background prompt on the Codex login of this computer's host. */
export const LlmCodexRequestSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('complete'),
    model: z.string().min(1).max(120),
    instructions: z.string().min(1).max(100_000),
    prompt: z.string().min(1).max(400_000),
    timeoutMs: z.number().int().positive().max(120_000)
  }).strict(),
  z.object({ action: z.literal('status') }).strict()
]);
export type LlmCodexRequest = z.infer<typeof LlmCodexRequestSchema>;

export const LlmCodexResultSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('complete'), text: z.string() }).strict(),
  z.object({
    action: z.literal('status'),
    available: z.boolean(),
    reason: z.enum(['no-login', 'host-offline', 'unverified']).optional()
  }).strict()
]);
export type LlmCodexResult = z.infer<typeof LlmCodexResultSchema>;
