import { runProgram } from '@zana-ai/zcc-plugin-sdk/code-mode';
import { BotValidationError, type Bot, type BotRoutine, type ProgramCheckpoint } from './model.js';

const tools = [
  { name: 'routines', description: 'List other routines in this conversation with name, enabled, status, lastRunAt and lastPrices.' },
  { name: 'clock', description: 'The scheduled time and current time in epoch milliseconds.' }
];

interface Decision {
  checkpoint: ProgramCheckpoint;
  post?: string;
  wake: boolean;
}

function decision(value: unknown, state: Record<string, unknown>, prompt: string): Decision {
  const result = value ?? {};
  if (typeof result !== 'object' || Array.isArray(result) ||
      Object.keys(result).some(key => !['post', 'wake', 'complete'].includes(key))) {
    throw new BotValidationError('Return nothing or an object with post, wake or complete.');
  }
  const { wake, complete, post } = result as Record<string, unknown>;
  if ((wake !== undefined && typeof wake !== 'boolean') || (complete !== undefined && typeof complete !== 'boolean') ||
      (post !== undefined && (typeof post !== 'string' || !post.trim() || post.length > 2000 || wake))) {
    throw new BotValidationError('Use boolean wake and complete. Post up to 2,000 characters or wake the agent, never both.');
  }
  if (wake && !prompt) throw new BotValidationError('Add instructions before waking the agent.');
  return { checkpoint: { state, complete: complete === true }, wake: wake === true,
    ...(typeof post === 'string' && { post: post.trim() }) };
}

// No plugin, host, filesystem or network dispatcher. Both reads are immutable
// snapshots scoped to the conversation that owns this routine.
export async function evaluateProgram(routine: BotRoutine, live?: { bot: Bot; at: number; dueAt: number }): Promise<Decision> {
  if (routine.kind !== 'program' || !routine.code) throw new BotValidationError('A Code Mode routine needs JavaScript.');
  const routines = live ? live.bot.routines
    .filter(row => row.id !== routine.id && row.topicThreadId === routine.topicThreadId)
    .map(row => ({
      name: row.name, enabled: row.enabled, status: row.runs?.[0]?.status ?? 'never',
      lastRunAt: row.lastRunAt ?? null, lastPrices: row.lastPrices ?? null,
    })) : [{ name: 'Example', enabled: true, status: 'quiet', lastRunAt: 1, lastPrices: null }];
  const clock = { now: live?.at ?? 2, dueAt: live?.dueAt ?? 2 };
  let result;
  try {
    result = await runProgram({
      code: routine.code, tools, fixtures: { routines, clock },
      store: live ? routine.programState ?? {} : {},
      limits: { maxCalls: 8, timeoutMs: 1500, maxStoreBytes: 4096, maxOutputBytes: 8192 },
    });
  } catch {
    // Exception text could contain state or be mistaken for an intervention.
    throw new BotValidationError('Code Mode failed. Check the JavaScript, await tools.routines({}) or tools.clock({}), and keep state below 4 KiB.');
  }
  return decision(result.value, result.store, routine.prompt);
}
