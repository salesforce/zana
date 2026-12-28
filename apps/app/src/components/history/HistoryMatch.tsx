// Mark a single literal occurrence per block. A repeated one-letter query in a
// million-character transcript must not create a million DOM nodes.
export function HistoryMatch({ text, query }: { text: string; query: string }) {
  if (!query) return text;
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return text;
  return <>{text.slice(0, at)}<mark>{text.slice(at, at + query.length)}</mark>{text.slice(at + query.length)}</>;
}
