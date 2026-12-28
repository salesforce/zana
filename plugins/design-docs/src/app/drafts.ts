import { useCallback, useState } from 'react';

// Keep unpublished content in this renderer only. Never include a draft in
// shared panel params, a plugin route, the document history or peer sync.
export class DraftCache<T> {
  private entries = new Map<string, T>();
  constructor(private readonly limit: number) {}
  get(key: string) { return this.entries.get(key); }
  set(key: string, value?: T) {
    this.entries.delete(key);
    if (value === undefined) return;
    this.entries.set(key, value);
    if (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value!);
  }
}

export const edits = new DraftCache<{ draft: string; saved: { content: string; revision: number; fileId: string } }>(12);
const text = new DraftCache<string>(120);

/** The setter is bound to its original key, including across an async submit. */
export function useDraftText(key: string) {
  const [, refresh] = useState(0);
  const set = useCallback((value: string) => {
    text.set(key, value || undefined);
    refresh(n => n + 1);
  }, [key]);
  return [text.get(key) ?? '', set] as const;
}
