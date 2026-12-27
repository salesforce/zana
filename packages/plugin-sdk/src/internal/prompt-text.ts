/**
 * Pure byte rules for text written into a CLI agent's prompt (#861): the paste
 * envelope shared by `reply`/`insert`/`submit`, the D8 text validator, and the
 * write chunker. No session state lives here; `PtyManager` supplies it.
 */

export const PROMPT_INSERT_MAX_CHARS = 16_000;
export const PROMPT_SUBMIT_MAX_CHARS = 2_000;
/** Largest single `proc.write` for prompt text, so a frame is never one huge write. */
export const PROMPT_WRITE_CHUNK_CHARS = 4096;

export const PASTE_START = '\x1b[200~';
export const PASTE_END = '\x1b[201~';

export type PromptTextMode = 'insert' | 'submit';

export type PromptTextErrorCode =
  | 'NOT_FOUND'
  | 'INVALID_TEXT'
  | 'TEXT_TOO_LONG'
  | 'DRAFT_PENDING'
  | 'SESSION_BUSY'
  | 'RECONNECTING'
  | 'AGENT_BUSY'
  | 'WRITE_FAILED'
  | 'PARTIAL';

export interface PromptTextFailure {
  ok: false;
  code: PromptTextErrorCode;
  /** INVALID_TEXT: code-point index of the first offending character. */
  index?: number;
  /** INVALID_TEXT: the offending code point as a number (never the character). */
  codepoint?: number;
  /** INVALID_TEXT / AGENT_BUSY: machine-readable refinement. */
  reason?: string;
  /** TEXT_TOO_LONG. */
  max?: number;
  length?: number;
  retryAfterMs?: number;
  /** PARTIAL / WRITE_FAILED on submit: the Return was not written. */
  submitted?: false;
}

/** The same envelope `reply()` has always built; `reply` output must not change. */
export function pasteEnvelope(text: string, bracketed: boolean): string {
  return bracketed ? `${PASTE_START}${text}${PASTE_END}` : text;
}

// Cc (incl. DEL, C1), Cf (incl. tags U+E0000-E007F, bidi, zero-width), Co, Cs
// (lone surrogates), Zl, Zp. Tab and newline are carved out by the caller.
const REJECTED = /^[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}]$/u;
const LEADING_CHARS = new Set(['!', '/', '#', '@', '\t']);

export function promptTextCap(mode: PromptTextMode): number {
  return mode === 'insert' ? PROMPT_INSERT_MAX_CHARS : PROMPT_SUBMIT_MAX_CHARS;
}

export function codePointLength(text: string): number {
  let n = 0;
  for (const _ of text) n += 1;
  return n;
}

/**
 * D8 validator. `allowNewline` is true only for insert on a provider that
 * statically has `submitViaBracketedPaste`. `clean` is whether the prompt is
 * known empty; the leading-character refusal applies to submit always and to
 * insert only when clean. Returns null when the text is acceptable.
 */
export function validatePromptText(
  text: unknown,
  opts: { mode: PromptTextMode; allowNewline: boolean; clean: boolean }
): PromptTextFailure | null {
  if (typeof text !== 'string' || text.length === 0) {
    return { ok: false, code: 'INVALID_TEXT', reason: 'empty' };
  }
  const max = promptTextCap(opts.mode);
  const length = codePointLength(text);
  if (length > max || new TextEncoder().encode(text).length > max * 4) {
    return { ok: false, code: 'TEXT_TOO_LONG', max, length };
  }
  let index = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) as number;
    if (ch === '\t' && opts.mode === 'insert') {
      // allowed
    } else if (ch === '\n' && opts.mode === 'insert' && opts.allowNewline) {
      // allowed only inside a statically confirmed paste
    } else if (ch === '\n') {
      return { ok: false, code: 'INVALID_TEXT', index, codepoint: cp, reason: 'newline' };
    } else if (REJECTED.test(ch)) {
      return { ok: false, code: 'INVALID_TEXT', index, codepoint: cp };
    }
    index += 1;
  }
  const first = String.fromCodePoint(text.codePointAt(0) as number);
  if ((opts.mode === 'submit' || opts.clean) && (LEADING_CHARS.has(first) || text === '?')) {
    return { ok: false, code: 'INVALID_TEXT', index: 0, codepoint: first.codePointAt(0), reason: 'leading_char' };
  }
  return null;
}

/** Split on code-point boundaries into pieces of at most `size` UTF-16 units. */
export function chunkText(text: string, size = PROMPT_WRITE_CHUNK_CHARS): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(text.length, i + size);
    if (end < text.length) {
      const last = text.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff) end -= 1; // do not split a surrogate pair
    }
    out.push(text.slice(i, end));
    i = end;
  }
  return out;
}

/**
 * Frame pieces to write in order. Start and end markers are never split from
 * their neighbours: the start rides with the first chunk, the end with the last.
 */
export function framePieces(text: string, bracketed: boolean): string[] {
  const chunks = chunkText(text);
  if (!bracketed) return chunks;
  chunks[0] = PASTE_START + chunks[0];
  chunks[chunks.length - 1] += PASTE_END;
  return chunks;
}

/**
 * Replace every code point the validator rejects with a space so dictated or attached text can be inserted.
 * Tab survives; newline survives only with `allowNewline` (insert on a bracketed-paste harness); `\r\n` and
 * `\r` count as one newline. The result is not guaranteed acceptable: the leading-character refusal, the length
 * caps and an empty result still apply at the host.
 */
export function sanitizeForPrompt(text: string, opts: { allowNewline?: boolean } = {}): string {
  let out = '';
  const source = String(text).replace(/\r\n?/g, '\n');
  for (const ch of source) {
    if (ch === '\t') out += ch;
    else if (ch === '\n') out += opts.allowNewline === true ? ch : ' ';
    else out += REJECTED.test(ch) ? ' ' : ch;
  }
  return out;
}
