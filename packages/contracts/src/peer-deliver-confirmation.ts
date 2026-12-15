/** Characters of the message a delivery confirmation quotes; the full text stays on the review card. */
export const PEER_CONFIRM_PREVIEW_CHARS = 4000;
/** Longest sender or recipient name a delivery confirmation shows. */
export const PEER_CONFIRM_NAME_CHARS = 80;

const flatten = (value: string) => value.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
const cap = (value: string, max: number) => (value.length > max ? `${value.slice(0, max)}…` : value);

export interface PeerDeliverConfirmationInput {
  text: string;
  from?: string | null;
  to?: string | null;
  /** The recipient thread was stopped; delivering resumes it. */
  paused: boolean;
}

/**
 * Text of the confirmation shown before a peer message is delivered, shared by the native desktop dialog
 * and the phone prompt. Callers pass server-read content only. Names and text are flattened to one line and capped.
 */
export function peerDeliverConfirmation(input: PeerDeliverConfirmationInput): { message: string; detail: string } {
  const from = cap(flatten(input.from ?? ''), PEER_CONFIRM_NAME_CHARS) || 'a peer';
  const to = cap(flatten(input.to ?? ''), PEER_CONFIRM_NAME_CHARS) || 'the recipient';
  const clean = flatten(input.text);
  const shown = cap(clean, PEER_CONFIRM_PREVIEW_CHARS);
  const more = clean.length > PEER_CONFIRM_PREVIEW_CHARS
    ? `\n(+${clean.length - PEER_CONFIRM_PREVIEW_CHARS} more characters: read the full message on the card.)` : '';
  return {
    message: `Deliver message from ${from} to ${to}?`,
    detail: `“${shown}”${more}\n\n${input.paused ? 'Resumes the stopped thread. ' : ''}Starts work with ${to}’s tools and permissions.`
  };
}
