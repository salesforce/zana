import { createHash } from 'node:crypto';
import { isNoChange, type BotRoutine } from './model.js';

export function digest(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

export function routineResult(routine: BotRoutine, answer: string, homeId?: string, useMailIds = false) {
  const header = /^(?:FINDING:[ \t]*([a-z0-9][a-z0-9._:-]{0,63})|(REPORT|ACTION_REQUIRED):?)[ \t]*(?:\r?\n|$)/i.exec(answer);
  const text = answer.slice(header?.[0].length ?? 0).trim();
  if (isNoChange(text)) return null;
  if (/^(?:(?:routine(?: run)?|check|run|task|job) )?(?:started|completed?|finished|succeeded|done)(?: successfully)?[.!]?$/i.test(text)) return null;
  const kind = header?.[2]?.toUpperCase();
  const key = header?.[1]?.toLowerCase();
  const previous = key && !routine.topicThreadId
    ? routine.findings?.find(row => row.key === key && row.homeId === homeId) : undefined;
  const fingerprint = digest(text.replace(/\s+/gu, ' '));
  if (kind === 'ACTION_REQUIRED') return { text, alert: fingerprint };
  // Gmail deduplicates by ID. Distinct requests can have identical summaries.
  if (kind !== 'REPORT' && !useMailIds) {
    if (/^(?:no (?:changes?|updates?)(?: detected)?|nothing (?:new|to report))[.!]?$/i.test(text)) return null;
    if (!previous && /^all clear[.!]?$/i.test(text)) return null;
    if (key && !routine.topicThreadId ? previous?.digest === fingerprint
      : routine.lastDigest === fingerprint || (!routine.lastDigest && routine.lastResult === text)) return null;
  }
  return { text, key, previous, fingerprint };
}

export function routineIntervention(error: string) {
  if (/\b(?:authentication required|not authenticated|not logged in|sign[ -]?in required|unauthorized|(?:token|credentials?|session) (?:has |have )?expired|invalid api key)\b/i.test(error)) {
    return 'Sign in again to the account used by this routine, then retry it.';
  }
  if (/\b(?:permission denied|access denied|insufficient permissions?|authorization required|approval required|authorized execution target has changed|no saved execution permissions)\b/i.test(error)) {
    return 'Check the routine’s permissions and execution target before retrying it.';
  }
  return undefined;
}
