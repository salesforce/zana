import type { LlmPromptEntry, LlmRunResult } from '@zana-ai/zcc-domain/llm';

export const TAB_NAMER_PROMPT_ID = 'builtin:tab-namer';

const NON_TASK_PHRASES = new Set([
  'hi', 'hello', 'hey', 'hiya', 'yo', 'sup', 'howdy', 'greetings', 'good morning', 'good afternoon', 'good evening',
  'thanks', 'thank you', 'thx', 'ty', 'cheers', 'ok', 'okay', 'k', 'kk', 'sure', 'yes', 'yeah', 'yep', 'yup', 'no', 'nope', 'nah',
  'lgtm', 'done', 'cool', 'nice', 'great', 'perfect', 'good', 'fine', 'got it', 'understood',
  'continue', 'go on', 'go ahead', 'proceed', 'carry on', 'keep going', 'keep working', 'resume', 'retry', 'try again',
  'hold', 'hold on', 'wait', 'stop', 'ship it', 'approve', 'approve me', 'test', 'testing', 'ping', 'help'
]);

/**
 * True for input with no nameable task: greetings, acknowledgements, bare
 * continue/hold nudges, or anything too short to carry a topic. The namer skips
 * these without spending a call or marking the id as named, so a later
 * substantive message can still title the tab. Pure.
 */
export function isNonTaskInstruction(prompt: string): boolean {
  const normalized = prompt
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\b(please|pls|there|again|now|team|claude)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Short ASCII is noise; 2 CJK characters can already be a task, so exempt non-ASCII.
  if (normalized.length < 4 && /^[\x00-\x7f]*$/.test(normalized) && !/\p{N}/u.test(normalized)) return true;
  return NON_TASK_PHRASES.has(normalized);
}

export interface RunTabNamerOnceArgs {
  id: string;
  prompt: string;
  namedIds: Set<string>;
  enabled: boolean;
  getEntry: (id: string) => LlmPromptEntry | null | undefined;
  run: (
    entry: LlmPromptEntry,
    vars: Record<string, string>,
    dedupeKey?: string
  ) => Promise<LlmRunResult>;
  /** Re-check after the call; the session/thread may have closed while haiku ran. */
  stillLive?: () => boolean;
  onError?: (err: unknown) => void;
}

/**
 * One-shot tab-namer: names a session or thread from its opening instruction.
 * Safe to call repeatedly — bails once fired, until the call resolves
 * failed/empty/thrown and releases the guard for a retry.
 */
export async function runTabNamerOnce(args: RunTabNamerOnceArgs): Promise<string | null> {
  const prompt = args.prompt.trim();
  if (!prompt || !args.enabled || args.namedIds.has(args.id)) return null;
  // Before namedIds.add: a skipped greeting must not consume the one-shot.
  if (isNonTaskInstruction(prompt)) return null;
  const entry = args.getEntry(TAB_NAMER_PROMPT_ID);
  if (!entry) return null;
  args.namedIds.add(args.id);
  try {
    const result = await args.run(entry, { prompt }, args.id);
    if (!result.ok || !result.text.trim()) {
      args.namedIds.delete(args.id);
      return null;
    }
    if (args.stillLive && !args.stillLive()) return null;
    return result.text.trim();
  } catch (err) {
    args.namedIds.delete(args.id);
    args.onError?.(err);
    return null;
  }
}

/** Resolve one canonical title: explicit input, one namer call, then fallback. */
export async function resolveNamedTitle(
  args: RunTabNamerOnceArgs & { explicitTitle?: string; fallbackTitle: string }
): Promise<string> {
  const explicit = args.explicitTitle?.trim();
  if (explicit) return explicit;
  return (await runTabNamerOnce(args))?.trim() || args.fallbackTitle;
}
