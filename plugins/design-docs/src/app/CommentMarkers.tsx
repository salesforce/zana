import { MessageSquare } from 'lucide-react';
import type { Marker } from '../shared/frame-protocol.js';

/** Place controls in the editor gutter, never inside user-authored markup. */
export function CommentMarkers({ markers, quotes, onOpen }: {
  markers: Marker[]; quotes: readonly string[]; onOpen?(quote: string): void;
}) {
  if (!onOpen) return null;
  let last = -24;
  return [...markers].sort((a, b) => a.top - b.top).map(({ index, top }) => {
    const quote = quotes[index];
    if (!quote) return null;
    last = Math.max(last + 24, top);
    return <button className="dd-marker" type="button" key={index} style={{ top: last }}
      aria-label={`Open comment on ${quote.slice(0, 80)}`} title={quote} onClick={() => onOpen(quote)}>
      <MessageSquare size={13} aria-hidden />
    </button>;
  });
}
