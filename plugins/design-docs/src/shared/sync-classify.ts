/**
 * One classification of a queued delivery, shared by the server (status, CLI counts) and the app, so the CLI
 * and the UI can never disagree about `failed` versus `waiting`.
 */

/** Longest stored or shown delivery error. */
export const MAX_SYNC_ERROR_LENGTH = 300;

/** Stored and shown when the other computer is holding a private draft until its own user also chooses Sync now. */
export const CONSENT_REQUIRED_ERROR = 'peer consent required: the other computer has not chosen Sync now';

/**
 * Stored on a queued delivery BEFORE its attempt starts and replaced when the attempt settles. If the worker is killed
 * mid-attempt (the event-loop watchdog gives no chance to run a catch), the marker is what is left behind: it names the
 * step and counts the consecutive attempts that never settled, so the next pass can skip, then park, that one doc.
 */
export const STALL_ERROR_PREFIX = 'worker stalled';

/** Consecutive unsettled attempts after which a delivery is parked until the owner syncs that doc. */
export const MAX_STALL_STRIKES = 2;

const STALL_PATTERN = /^worker stalled in ([a-z0-9-]{1,32}) \((?:strike (\d{1,3})|parked after (\d{1,3}) strikes)\)/;

function stallStep(step: string): string {
  return step.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 32);
}

/** The in-flight marker: written before an attempt, replaced when it settles. Shown as "waiting", never as an error. */
export function stallError(step: string, strikes: number): string {
  return `${STALL_ERROR_PREFIX} in ${stallStep(step)} (strike ${Math.max(1, Math.floor(strikes))}): ` +
    'the plugin stopped responding during this step; this doc is retried later, and parked after repeated stalls until you sync it';
}

/** The parked marker: the doc stalled the worker `strikes` times in a row and is left alone until the owner syncs it. */
export function parkedStallError(step: string, strikes: number): string {
  return `${STALL_ERROR_PREFIX} in ${stallStep(step)} (parked after ${Math.max(1, Math.floor(strikes))} strikes): ` +
    'sending this doc stopped the plugin each time, so it was set aside; choose Sync on this doc to retry it';
}

/**
 * Stored on a SENDER's delivery when the receiving computer answered that it parked this doc: applying it stopped the
 * receiver's own worker `strikes` times in a row. Wording avoids every offline/409/5xx pattern, so the reconnect sweep
 * never revives it; only an owner's Sync on that doc does.
 */
export const RECEIVER_STALL_PREFIX = 'receiver stalled';
const RECEIVER_PARKED_PATTERN = /^receiver stalled in ([a-z0-9-]{1,32}) \(parked after (\d{1,3}) strikes\)/;

export function receiverParkedError(step: string, strikes: number): string {
  return `${RECEIVER_STALL_PREFIX} in ${stallStep(step)} (parked after ${Math.max(1, Math.floor(strikes))} strikes): ` +
    'the other computer stopped responding while applying this doc, so it set the doc aside; choose Sync this doc on both computers to retry it';
}

/** The step and strike count of a receiver-parked delivery error, or null for any other error text. */
export function parseReceiverParked(message: string | null | undefined): { step: string; strikes: number } | null {
  const match = message ? RECEIVER_PARKED_PATTERN.exec(message) : null;
  return match ? { step: match[1]!, strikes: Number(match[2]) } : null;
}

/**
 * True for a doc set aside after repeated stalls, on either side: this computer's own sync worker (a local park) or the
 * other computer's (a receiver park). Every surface that offers a retry decides with this one predicate.
 */
export function isParkedError(message: string | null | undefined): boolean {
  return !!parseStall(message)?.parked || !!parseReceiverParked(message);
}

/** The one button name per case: a local park is retried here ("Retry this doc"); a receiver park is synced on both computers ("Sync this doc"). */
export const RETRY_LOCAL_PARK_LABEL = 'Retry this doc';
export const SYNC_DOC_LABEL = 'Sync this doc';
export function docActionLabel(message: string | null | undefined): string {
  return parseStall(message)?.parked ? RETRY_LOCAL_PARK_LABEL : SYNC_DOC_LABEL;
}

/** The step, strike count and parked flag of a stall marker, or null for any other error text. */
export function parseStall(message: string | null | undefined): { step: string; strikes: number; parked: boolean } | null {
  const match = message ? STALL_PATTERN.exec(message) : null;
  if (!match) return null;
  return { step: match[1]!, strikes: Number(match[2] ?? match[3]), parked: match[3] !== undefined };
}

/** A failed delivery that only means the other computer was not reachable; it is retried on its own. */
export function isOfflineSyncError(message: string): boolean {
  // The receiver cancelling a request (its 30s cap, grant lease change, dropped socket) or asking us to slow down clears on its own.
  return /unavailable|timed? ?out|not connected|disconnect|ECONN|ENOTFOUND|EHOSTUNREACH|authorization changed|^peer consent required|^peer request failed: (?:408|429|409: peer-request-cancelled)\b/i.test(message);
}

/** Receipt stages stored as the "reason" when the other computer answered but did not finish: not errors. */
const STAGE_TOKENS = new Set(['received', 'merged', 'synced', 'conflict', 'blocked']);

export function isStageToken(message: string | null | undefined): boolean {
  return !!message && STAGE_TOKENS.has(message);
}

/** `failed` only for a real, non-offline error; no error, a stage token or an offline error is `waiting`. */
export function classifyDelivery(message: string | null | undefined): 'waiting' | 'failed' {
  if (!message || isStageToken(message)) return 'waiting';
  // An in-flight stall marker is not an error (every healthy send carries one); only a parked doc needs the owner.
  const stall = parseStall(message);
  if (stall) return stall.parked ? 'failed' : 'waiting';
  if (parseReceiverParked(message)) return 'failed';
  return isOfflineSyncError(message) ? 'waiting' : 'failed';
}

/** Redacts credentials and query strings, collapses whitespace and truncates; safe to store, log and show. */
export function boundSyncError(message: string): string {
  const clean = message
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[redacted]@')
    .replace(/\b(authorization|proxy-authorization)\b\s*[:=]\s*(?:bearer|basic)?\s*[^\s,;"']+/gi, '$1: [redacted]')
    .replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [redacted]')
    .replace(/\b(token|access_token|refresh_token|api[_-]?key|secret|password|passwd|signature|sig)\b(["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s&,;"']+)/gi, '$1$2[redacted]')
    .replace(/\?[^\s"')]*/g, '?[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > MAX_SYNC_ERROR_LENGTH ? `${clean.slice(0, MAX_SYNC_ERROR_LENGTH - 1)}…` : clean;
}

export interface PeerFault { code: 'enrollment' | 'grant' | 'consent' | 'stall'; hint: string; /** The other computer, not this one, stopped. */ side?: 'receiver' }

/**
 * The likely cause behind a computer's newest error, with advice. Derived from error text only: the plugin cannot see
 * pair state, and the link can read "connected" while the pairing is revoked, so the error is the only evidence.
 */
export function diagnoseFault(message: string | null | undefined): PeerFault | null {
  if (!message) return null;
  if (/^peer consent required/i.test(message)) {
    return { code: 'consent', hint: 'A private draft stays on this computer until both computers agree. Open Design Docs on the other computer and choose Sync now; the draft then sends on its own. Pairing is fine.' };
  }
  const receiver = parseReceiverParked(message);
  if (receiver) {
    return { code: 'stall', side: 'receiver', hint: `The other computer stopped responding while applying this doc (step: ${receiver.step}), so it set the doc aside and its other docs keep syncing. Choose Sync this doc on this computer and on the other computer to retry it; if it recurs, report the step name.` };
  }
  if (parseStall(message)?.parked) {
    return { code: 'stall', hint: 'Sending this doc stopped the sync worker, so it was set aside and the other docs keep syncing. Choose Retry this doc to retry just it; if it stalls again, keep the step name from the error and report it.' };
  }
  if (/enrollment changed|revoked/i.test(message)) {
    return { code: 'enrollment', hint: 'Pairing with this computer was changed or revoked. The link can still show connected. This can clear on its own after Zana restarts; if Sync Now keeps failing the same way, pair the two computers again.' };
  }
  if (/peer grant unavailable/i.test(message)) {
    return { code: 'grant', hint: 'This computer was not listed as connected with a grant when the send was tried. Sync Now retries it.' };
  }
  return null;
}

/** A short, fixed code for logs and diagnostics: never the message itself, so nothing secret can ride along. */
export function deliveryReasonCode(message: string | null | undefined): string {
  if (!message) return 'none';
  if (isStageToken(message)) return `stage-${message}`;
  // Fixed, more specific codes so a log reader can tell "receiver cancelled the request" and "pairing changed" from plain offline.
  if (/^peer request failed: 409: peer-request-cancelled\b/i.test(message)) return 'peer-cancelled';
  if (/^peer consent required/i.test(message)) return 'needs-consent';
  const stall = parseStall(message);
  if (stall) return stall.parked ? 'stalled' : 'sending';
  if (parseReceiverParked(message)) return 'receiver-stalled';
  if (/enrollment changed|revoked/i.test(message)) return 'enrollment';
  return isOfflineSyncError(message) ? 'offline' : 'error';
}
