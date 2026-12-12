const DRIVE_DESTINATION_START = /\]\(([A-Za-z]:[\\/])/gu;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/u;

/**
 * Index of the ")" that closes a link destination starting at `from`, counting
 * nested parentheses, or -1 when the line ends first.
 */
function closingParen(line: string, from: number): number {
  let depth = 0;
  for (let i = from; i < line.length; i += 1) {
    if (line[i] === '(') depth += 1;
    else if (line[i] === ')') {
      if (depth === 0) return i;
      depth -= 1;
    }
  }
  return -1;
}

/** Rewrites `](C:\a b\c.md)` to `](C:/a%20b/c.md)`; destinations without a space are left alone. */
function encodeDriveDestinations(segment: string): string {
  let out = '';
  let last = 0;
  for (const match of segment.matchAll(DRIVE_DESTINATION_START)) {
    const start = match.index + 2;
    if (start < last) continue;
    const end = closingParen(segment, start);
    if (end < 0) break;
    const destination = segment.slice(start, end);
    if (!destination.includes(' ') || /[<>"\t]/u.test(destination)) continue;
    // Windows file names cannot contain "/", so turning "\" into "/" is lossless
    // and keeps the parser from treating "\(" or "\_" as an escape.
    out += segment.slice(last, start) + destination.replace(/\\/gu, '/').replace(/ /gu, '%20');
    last = end;
  }
  return out + segment.slice(last);
}

/** Applies the rewrite to the text outside inline code spans of one line. */
function rewriteOutsideInlineCode(line: string): string {
  if (!line.includes('](')) return line;
  let result = '';
  let plainFrom = 0;
  let index = 0;
  while (index < line.length) {
    if (line[index] !== '`') { index += 1; continue; }
    let runEnd = index;
    while (line[runEnd] === '`') runEnd += 1;
    const run = line.slice(index, runEnd);
    const close = line.indexOf(run, runEnd);
    const closeIsRun = close >= 0 && line[close + run.length] !== '`' && line[close - 1] !== '`';
    if (!closeIsRun) { index = runEnd; continue; }
    result += encodeDriveDestinations(line.slice(plainFrom, index)) + line.slice(index, close + run.length);
    index = plainFrom = close + run.length;
  }
  return result + encodeDriveDestinations(line.slice(plainFrom));
}

/**
 * Assistants often write a Windows path with plain spaces as a link
 * destination: `[Doc](C:\Users\me\My Project\notes.md)`. CommonMark forbids
 * spaces there, so the text would stay literal. Before parsing, rewrite only
 * those destinations (a drive letter, then a path up to the matching ")" on
 * the same line) into percent-encoded forward-slash form, which the existing
 * file-link handling already understands. Fenced code, indented code and
 * inline code are left untouched. The rewrite changes text length, so callers
 * that map rendered nodes back to source offsets must not use it.
 */
export function encodeDriveLinkDestinations(text: string): string {
  if (!text.includes('](')) return text;
  const lines = text.split('\n');
  let fence: { char: string; length: number } | null = null;
  let previousBlank = true;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const opened = line.match(FENCE_OPEN)?.[1];
    if (fence) {
      const closing = new RegExp(`^ {0,3}${fence.char}{${fence.length},}\\s*$`, 'u');
      if (closing.test(line)) fence = null;
    } else if (opened) {
      fence = { char: opened[0]!, length: opened.length };
    } else if (!(previousBlank && /^(?: {4}|\t)/u.test(line))) {
      lines[i] = rewriteOutsideInlineCode(line);
    }
    previousBlank = line.trim() === '';
  }
  return lines.join('\n');
}
