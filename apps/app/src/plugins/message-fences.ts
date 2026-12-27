import { closesFence, parseFenceOpen, type OpenFence } from '../components/markdown-block-scan.js';
import type { ParsedMessageDirective } from './plugin-slot-resolvers.js';

export type FenceDirective = ParsedMessageDirective & {
  fence?: { body: string; status: 'streaming' | 'closed'; offset: number };
};

/** Only top-level, explicitly registered languages can replace code. Keep
 * directives in examples and inside generated pages inert. */
export function messageFences(text: string, languages: Set<string>, streaming: boolean) {
  const ranges: Array<{ start: number; end: number }> = [];
  const directives: FenceDirective[] = [];
  let open: { marker: OpenFence; start: number; body: number; name: string } | undefined;
  function finish(at: number, end: number, closed: boolean) {
    if (!open) return;
    const { start, name } = open;
    ranges.push({ start, end });
    if (!languages.has(name) || (!closed && !streaming)) return;
    const body = text.slice(open.body, at).replace(/\r?\n$/, '');
    if (closed && !body.trim()) return;
    directives.push({
      name, start, end, source: text.slice(start, end), attributes: {},
      fence: { body, status: closed ? 'closed' : 'streaming', offset: start }
    });
  }
  if (/`{3}|~{3}/.test(text)) {
    for (const match of text.matchAll(/^.*$/gm)) {
      const line = match[0];
      const start = match.index;
      if (open) {
        if (closesFence(line, open.marker) && /^ {0,3}[^ ]/.test(line)) {
          finish(start, start + line.length, true);
          open = undefined;
        }
        continue;
      }
      const marker = parseFenceOpen(line);
      if (!marker || !/^ {0,3}[`~]/.test(line)) continue;
      const name = line.trimStart().slice(marker.length).trim();
      if (marker.char === '`' && name.includes('`')) continue;
      const end = start + line.length;
      open = { marker, start, body: end + (text[end] === '\r' ? 2 : 1), name };
    }
    finish(text.length, text.length, false);
  }
  return { directives, ranges };
}
