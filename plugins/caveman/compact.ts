// Shared by the local preview and the plugin worker. No file or process access.
export const formats = ['tests', 'logs', 'search', 'diff'] as const;
export type Format = (typeof formats)[number];
export const inputLimit = 1024 * 1024;
const bodyLimit = 5600;
const encoder = new TextEncoder();
export const byteSize = (s: string) => encoder.encode(s).length;
export function isFormat(s: unknown): s is Format {
  return formats.some((v) => v === s);
}
export type Reduction = {
  text: string;
  originalBytes: number;
  originalLines: number;
  omittedLines: number;
  clippedLines: number;
  omittedDiagnostics: number;
  compacted: boolean;
};

const critical =
  /\b(?:fail(?:ed|ures?)?|failing|errors?|fatal|panic|warn(?:ings?)?|flaky|exception|traceback|abort(?:ed)?|cancel(?:led|ed)?|timed? ?out|timeout|denied|conflict|unsafe|retry|retrying|skipped|exit code)\b|[×✗✖]|\b\w+Error\b/i;
const failure =
  /\b(?:fail(?:ed|ures?)?|errors?|fatal|panic|traceback|exception|cancelled|timeout|timed out|exit code)\b|[×✗✖]|\b\w+Error\b/i;
const success = /^\s*(?:PASS\b|[✓✔]|ok \d+\b|\[PASS\])/i;
const summary =
  /^\s*(?:Test (?:Files|Suites)|Tests?\s+\d|Duration\s+\d|\d+ (?:tests? |specs? )?(?:passed|failed|skipped)|Ran all test suites|Snapshots:)/i;
const diffHeader =
  /^(?:diff --git |@@|[+-]{3} |(?:new|deleted) file mode|(?:rename|copy) (?:from|to) |Binary files |GIT binary patch|[?]{2} |[A-Z?]{1,2}\s|[+ -]?(?:<{7}|={7}|>{7}))/;
const sensitive =
  /\b(?:auth(?:orize|entication)?|token|password|permissions?|secrets?|admin|security|allowlist|credential|bypass)\b/i;
const color = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

// Smaller rank wins. Selection is bounded before restoring the source order.
export function compact(format: Format, original: string): Reduction {
  const originalBytes = byteSize(original);
  if (originalBytes > inputLimit) throw Error('Input exceeds 1 MiB.');
  if (original.includes('\0')) throw Error('Text input required.');
  const source = original.endsWith('\n') ? original.slice(0, -1) : original;
  const lines = original.length ? source.split('\n') : [];
  const originalLines = lines.length;
  const unchanged = {
    text: original,
    originalBytes,
    originalLines,
    omittedLines: 0,
    clippedLines: 0,
    omittedDiagnostics: 0,
    compacted: false,
  };
  if (originalBytes < 360) return unchanged;
  if (lines.length > 100000) throw Error('More than 100,000 lines. Narrow the input.');
  const ranks: number[][] = [[], [], [], [], []];
  const important = new Set<number>();
  const seen = new Map<string, number>();
  const repeats = new Map<number, number>();
  const paths = new Map<string, number>();
  const clean = lines.map((line) => line.replace(color, '').replace(/\r$/, ''));
  let following = 0;
  for (const [i, line] of clean.entries()) {
    const key = line.trim();
    if (!key) continue;
    const alert =
      critical.test(line) || summary.test(line) || /^\s*[A-Z][A-Z0-9]{1,40}_[A-Z0-9_]+\b/.test(line);
    let rank = 4;
    if (format === 'search') {
      // Matching the word "error" in hundreds of hits should not crowd out a different file.
      const match = /^(.{1,1024}?):\d+[:-]/.exec(line);
      if (match) {
        const count = paths.get(match[1]) ?? 0;
        paths.set(match[1], count + 1);
        rank = count === 0 ? 1 : count === 1 ? 2 : 4;
      } else rank = alert ? 0 : 2;
    } else if (format === 'diff') {
      if (diffHeader.test(line)) rank = 1;
      else if (/^[+-]/.test(line)) rank = sensitive.test(line) || alert ? 0 : 2;
      else rank = alert ? 1 : 4;
    } else {
      const repeat = seen.get(key);
      if (repeat !== undefined && (!following || alert)) {
        repeats.set(repeat, (repeats.get(repeat) ?? 1) + 1);
        if (alert) following = 3;
        continue;
      }
      seen.set(key, i);
      if (alert) {
        rank = failure.test(line) || summary.test(line) ? 0 : 1;
        following = 3;
      } else if (following > 0) {
        rank = 1;
        following--;
      } else rank = success.test(line) ? 4 : 3;
    }
    if (rank <= 1) important.add(i);
    if (rank === 4 && i > 1 && i < lines.length - 2) continue;
    if (rank >= 2 && (i < 2 || i >= lines.length - 2)) rank = 2;
    ranks[rank].push(i);
  }
  const selected = new Map<number, string>();
  let used = 0,
    clippedLines = 0;
  for (const indices of ranks) {
    for (const i of indices) {
      if (used >= bodyLimit - 10) break;
      const line = clean[i];
      let snippet = line;
      if (line.length > 460) {
        snippet =
          line.slice(0, 320).replace(/[\uD800-\uDBFF]$/, '') +
          ' … ' +
          line.slice(-120).replace(/^[\uDC00-\uDFFF]/, '');
      }
      const rendered = i + 1 + '│ ' + snippet + (repeats.has(i) ? ' [×' + repeats.get(i) + ']' : '');
      const cost = byteSize(rendered) + 1;
      if (used + cost > bodyLimit) continue;
      if (snippet !== line) clippedLines++;
      used += cost;
      selected.set(i, rendered);
    }
  }
  const omittedLines = originalLines - selected.size;
  if (!omittedLines && !clippedLines) return unchanged;
  const omittedDiagnostics = [...important].filter((i) => !selected.has(i)).length;
  const text = [...selected.keys()]
    .sort((a, b) => a - b)
    .map((i) => selected.get(i))
    .join('\n');
  // Budget for the status, omission counts and recovery command as well.
  if (byteSize(text) + 280 >= originalBytes) return unchanged;
  return { ...unchanged, text, omittedLines, clippedLines, omittedDiagnostics, compacted: true };
}
