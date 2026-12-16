const DRIVE_DESTINATION_START = /\]\(([A-Za-z]:[\\/])/gu;
// A backtick fence's info string cannot contain a backtick (that is an inline span).
const FENCE_OPEN = /^(?:\s*>)*\s*(?:(`{3,})(?!.*`)|(~{3,}))/u;
const INDENTED = /^(?: {4}|\t)/u;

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

/**
 * Rewrites `](C:\a b\c.md)` to `](C:/a%20b/c.md)` on one line. Destinations
 * without a space are left alone. "%" and "#" are legal in Windows names, so
 * they are encoded too (a bare "%" would be malformed, "#" would start a fragment).
 */
/** True when the "]" at `close` ends the alt text of an image (`![alt](...)`). */
function closesImageAlt(line: string, close: number): boolean {
  let depth = 0;
  for (let i = close; i >= 0; i -= 1) {
    if (line[i] === ']') depth += 1;
    else if (line[i] === '[') {
      depth -= 1;
      if (depth === 0) return line[i - 1] === '!';
    }
  }
  return false;
}

function encodeDriveDestinations(line: string): string {
  let out = '';
  let last = 0;
  for (const match of line.matchAll(DRIVE_DESTINATION_START)) {
    const start = match.index + 2;
    if (start < last || closesImageAlt(line, match.index)) continue;
    const end = closingParen(line, start);
    if (end < 0) break;
    const destination = line.slice(start, end);
    if (!destination.includes(' ') || /[<>"\t]/u.test(destination)) continue;
    // Windows file names cannot contain "/", so turning "\" into "/" is lossless
    // and keeps the parser from treating "\(" or "\_" as an escape.
    const encoded = destination.replace(/\\/gu, '/').replace(/%/gu, '%25').replace(/ /gu, '%20').replace(/#/gu, '%23');
    out += line.slice(last, start) + encoded;
    last = end;
  }
  return out + line.slice(last);
}

/** Rewrites every line of a text that holds no code span, keeping each destination on its own line. */
function encodeLines(text: string): string {
  return text.includes('](') ? text.split('\n').map(encodeDriveDestinations).join('\n') : text;
}

/**
 * Rewrites a paragraph, leaving inline code spans untouched. A code span can
 * cross line breaks, so spans are found over the whole paragraph; a
 * destination still has to close on its own line.
 */
function encodeParagraph(text: string): string {
  let result = '';
  let plainFrom = 0;
  let index = 0;
  while (index < text.length) {
    if (text[index] !== '`') { index += 1; continue; }
    let runEnd = index;
    while (text[runEnd] === '`') runEnd += 1;
    const run = text.slice(index, runEnd);
    let close = text.indexOf(run, runEnd);
    while (close >= 0 && (text[close + run.length] === '`' || text[close - 1] === '`')) {
      close = text.indexOf(run, close + 1);
    }
    if (close < 0) { index = runEnd; continue; }
    result += encodeLines(text.slice(plainFrom, index)) + text.slice(index, close + run.length);
    index = plainFrom = close + run.length;
  }
  return result + encodeLines(text.slice(plainFrom));
}

function fenceClosed(line: string, fence: { char: string; length: number }): boolean {
  const closing = new RegExp(`^(?:\\s*>)*\\s*${fence.char}{${fence.length},}\\s*$`, 'u');
  return closing.test(line);
}

/**
 * Assistants often write a Windows path with plain spaces as a link
 * destination: `[Doc](C:\Users\me\My Project\notes.md)`. CommonMark forbids
 * spaces there, so the text would stay literal. Before parsing, rewrite only
 * those destinations (a drive letter, then a path up to the matching ")" on
 * the same line) into percent-encoded forward-slash form, which the existing
 * file-link handling already understands. Fenced code (at any indentation),
 * indented code blocks and inline code spans, including spans that cross line
 * breaks, are left untouched. When unsure whether a line is code (for example
 * a list item's indented paragraph) the line is left as written, so the link
 * stays literal rather than being rewritten inside code. The rewrite changes
 * text length, so callers that map rendered nodes back to source offsets
 * must not use it.
 */
export function encodeDriveLinkDestinations(text: string): string {
  if (!text.includes('](')) return text;
  const out: string[] = [];
  let paragraph: string[] = [];
  let fence: { char: string; length: number } | null = null;
  let indentedCode = false;
  let previousBlank = true;
  const flush = () => {
    if (paragraph.length) out.push(...encodeParagraph(paragraph.join('\n')).split('\n'));
    paragraph = [];
  };
  for (const line of text.split('\n')) {
    const blank = line.trim() === '';
    const opened = line.match(FENCE_OPEN);
    if (fence) {
      if (fenceClosed(line, fence)) fence = null;
      out.push(line);
    } else if (blank) {
      flush();
      out.push(line);
    } else if (indentedCode && INDENTED.test(line)) {
      out.push(line);
    } else if (previousBlank && INDENTED.test(line)) {
      indentedCode = true;
      out.push(line);
    } else if (opened) {
      indentedCode = false;
      flush();
      const marks = (opened[1] ?? opened[2])!;
      fence = { char: marks[0]!, length: marks.length };
      out.push(line);
    } else {
      indentedCode = false;
      paragraph.push(line);
    }
    previousBlank = blank;
  }
  flush();
  return out.join('\n');
}
