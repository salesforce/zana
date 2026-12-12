/** Characters of the message the native delivery confirmation shows; the full text stays on the review card. */
export const PEER_DIALOG_PREVIEW_CHARS = 240;

const flatten = (value: string) => value.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();

/** Detail text of the native confirmation for delivering a peer message. Main builds it from server-read content only. */
export function peerDeliverDetail(text: string, recipient: string, paused: boolean): string {
  const clean = flatten(text);
  const shown = clean.length > PEER_DIALOG_PREVIEW_CHARS ? `${clean.slice(0, PEER_DIALOG_PREVIEW_CHARS)}…` : clean;
  const more = clean.length > PEER_DIALOG_PREVIEW_CHARS
    ? `\n(+${clean.length - PEER_DIALOG_PREVIEW_CHARS} more characters: read the full message on the card.)` : '';
  return `“${shown}”${more}\n\n${paused ? 'Resumes the stopped thread. ' : ''}Starts work with ${recipient}’s tools and permissions.`;
}
