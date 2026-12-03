import {
  permissionModeSchema,
  promptInputSchema,
  reasoningLevelSchema,
  serviceTierSchema
} from '@zana-ai/zcc-domain/thread-runtime';
import { z } from 'zod';
import { BotValidationError, MAX_PROMPT_LENGTH } from './model.js';

const MAX_CHANNEL_SUBMISSION_BYTES = 256 * 1024;
const shortIdentifier = z.string().trim().min(1).max(256);
const composerExecution = z.object({
  providerId: shortIdentifier.nullish().transform(value => value ?? undefined),
  model: shortIdentifier.nullish().transform(value => value ?? undefined),
  reasoningLevel: reasoningLevelSchema.nullish().transform(value => value ?? undefined),
  permissionMode: permissionModeSchema.nullish().transform(value => value ?? undefined),
  serviceTier: serviceTierSchema.nullish().transform(value => value ?? undefined),
  acpMode: shortIdentifier.nullish().transform(value => value ?? undefined)
});
const composerInput = z.array(promptInputSchema).min(1).max(64);

export interface ChannelSubmission {
  input: z.infer<typeof composerInput>;
  execution?: z.infer<typeof composerExecution>;
}

export function parseChannelSubmission(rawInput: unknown, rawExecution: unknown): { text: string; submission: ChannelSubmission } {
  const decoded = composerInput.safeParse(rawInput);
  if (!decoded.success || decoded.data.some(part => part.visibility === 'agent-only')) {
    throw new BotValidationError('Invalid channel message or attachment.');
  }
  const execution = composerExecution.optional().safeParse(rawExecution);
  if (!execution.success) throw new BotValidationError('Invalid channel execution settings.');
  const input = decoded.data;
  const text = input.flatMap(part => part.type === 'text' && part.text.trim() ? [part.text.trim()] : []).join('\n\n');
  const attachments = input.filter(part => part.type !== 'text');
  if (!text && !attachments.length) throw new BotValidationError('Enter a message or attach a file.');
  const submission: ChannelSubmission = { input, execution: execution.data };
  if (Buffer.byteLength(JSON.stringify(submission)) > MAX_CHANNEL_SUBMISSION_BYTES) {
    throw new BotValidationError('Channel message exceeds the submission size limit.');
  }
  const preview = text.length > MAX_PROMPT_LENGTH ? `${text.slice(0, MAX_PROMPT_LENGTH - 1)}…` : text;
  return {
    text: preview || (attachments.length === 1 ? 'Attachment' : `${attachments.length} attachments`),
    submission
  };
}
