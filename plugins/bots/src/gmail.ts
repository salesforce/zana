import { BotValidationError, slugify, type Bot, type BotRoutine } from './model.js';

const NAME = 'Gmail requests and follow-ups';

export function isGmailMonitor(bot: Bot, routine: BotRoutine): boolean {
  return !!bot.isPrimaryAssistant && routine.id === slugify(NAME)
    && !routine.topicThreadId && routine.runAt === undefined && (routine.kind ?? 'agent') === 'agent';
}

export const GMAIL_DISCONNECTED = 'Connect and enable Google Workspace for Gmail, then choose Run now in Zana’s routines.';

export function gmailNeedsSignIn(routine: BotRoutine): boolean {
  const latest = routine.runs?.find(run => run.status !== 'running');
  // Older versions posted interventions and saved them as the last result.
  // Never interpret a normal mail summary as a setup request.
  const error = latest?.status === 'failed' ? latest.error : routine.lastAlert ? routine.lastResult : undefined;
  if (!error) return false;
  if (error === GMAIL_DISCONNECTED) return true;
  return /\b(?:gmail|google workspace)\b/i.test(error) &&
    /\b(?:reconnect|disconnected|connect (?:your |the )?google|(?:not|isn['’]t|wasn['’]t) (?:connected|signed in)|sign[ -]?in|signed out|authentication required)\b/i.test(error);
}

export const GMAIL_DELIVERY = `If the Google Workspace account is disconnected or disabled, return only DISCONNECTED. Only report important new requests and due unanswered follow-ups. For mail results, prepend a separate line before the usual result (including any FINDING line) with one event per linked thread, for example GMAIL_EVENTS: new-1234567890abcdef reminder-abcdef0123456789. Use the actual Gmail message ID, never the thread ID in its place. Use reminder- only for a due follow-up. Omit this line for errors and NO_CHANGE.`;

// The monitor owns its scan checkpoint. Keep delivery deduplication
// independent of the model's wording, including for unkeyed batches.
export function gmailDeliveryEvents(routine: BotRoutine, text: string, header?: string) {
  const threads = new Set(Array.from(text.matchAll(/https:\/\/mail\.google\.com\/mail\/(?:u\/\d+\/)?#(?:all|inbox)\/([a-f0-9]{8,32})\b/gi),
    match => 'mail-' + match[1]!.toLowerCase()));
  if (!threads.size) throw new BotValidationError('Gmail check returned no verifiable thread link.');
  const events = header === undefined ? [...threads] : header.trim().toLowerCase().split(/\s+/);
  if (threads.size > 50 || events.length !== threads.size || new Set(events).size !== events.length ||
      (header !== undefined && events.some(id => !/^(new|reminder)-[a-f0-9]{8,32}$/.test(id)))) {
    throw new BotValidationError('Gmail check returned invalid message IDs.');
  }
  const seen = new Set(routine.gmailEvents ?? routine.findings?.map(row => row.key));
  // Without message IDs a rephrased result is indistinguishable from a
  // duplicate. Only previously unseen threads can trigger an alert.
  if (events.every(id => seen.has(id))) return;
  return [...new Set([...seen, ...threads, ...events])].slice(-512);
}
