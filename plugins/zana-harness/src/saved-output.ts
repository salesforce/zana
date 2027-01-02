import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';

const MAX_SAVED_BYTES = 16 * 1024 * 1024;
const MAX_PAGE_BYTES = 32 * 1024;
const RETAIN = 20;
const needle = z.string().min(1).max(256);
export const outputArgs = z.strictObject({
  id: z.uuid(),
  offset: z.int().nonnegative().optional(),
  max_bytes: z.int().min(4).max(MAX_PAGE_BYTES).optional(),
  search: needle.optional(),
  grep: needle.optional(),
});

const failure = (text: string) => ({ success: false, contentItems: [{ type: 'inputText', text }] });
const envelope = z.object({
  success: z.boolean(),
  contentItems: z.array(
    z.object({
      type: z.string(),
      text: z.string().optional(),
    }),
  ),
});

// Preserve the original UTF-16 offsets used by script_output. Never split a
// surrogate pair, even if the requested offset is inside one.
export function boundary(text: string, offset: number) {
  const code = text.charCodeAt(offset);
  return offset > 0 && code >= 0xdc00 && code <= 0xdfff ? offset - 1 : offset;
}

export function page(text: string, from: number, maxBytes?: number) {
  let end = Math.min(text.length, from + (maxBytes ?? 2048));
  while (end > from) {
    end = boundary(text, end);
    const part = text.slice(from, end);
    // Pi also truncates the JSON wrapper. Leave room for metadata and escaped text.
    if (
      Buffer.byteLength(part) <= (maxBytes ?? MAX_PAGE_BYTES) &&
      Buffer.byteLength(JSON.stringify(part)) <= 48 * 1024
    )
      return part;
    end = from + Math.floor((end - from) * 0.8);
  }
  return '';
}

export class SavedOutputs {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS outputs (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TRIGGER IF NOT EXISTS prune_outputs AFTER INSERT ON outputs BEGIN
        DELETE FROM outputs WHERE rowid NOT IN (SELECT rowid FROM outputs ORDER BY rowid DESC LIMIT ${RETAIN});
      END;
    `);
  }

  private save(data: string) {
    const bytes = Buffer.byteLength(data);
    if (bytes > MAX_SAVED_BYTES)
      return failure('Output exceeds the 16 MiB storage limit. Narrow the original request.');
    const outputId = randomUUID();
    // Preserve the exact bytes, including embedded NULs in plain-text output.
    this.db.prepare('INSERT INTO outputs VALUES (?,?)').run(outputId, Buffer.from(data));
    return {
      outputId,
      characters: data.length,
      bytes,
      truncated: true,
      preview: data.slice(0, boundary(data, Math.min(data.length, 800))),
      retrieve:
        'Use script_output({id: outputId, offset: 0}) or search for literal text. Follow nextOffset without re-running the tool.',
    };
  }

  program(value: unknown) {
    const text = JSON.stringify(value);
    return Buffer.byteLength(text) <= 8192 ? value : this.save(text);
  }

  direct(value: unknown) {
    const parsed = envelope.safeParse(value);
    const text = parsed.success
      ? parsed.data.contentItems
          .map((item) =>
            item.type === 'inputText' && item.text !== undefined ? item.text : '[non-text result]',
          )
          .join('\n')
      : typeof value === 'string'
        ? value
        : JSON.stringify(value ?? null);
    // Match Pi Durable's default byte and line limits before its head clipping.
    if (Buffer.byteLength(text) <= 50 * 1024 && text.split('\n', 2001).length <= 2000) return value;
    const saved = this.save(text);
    if ('success' in saved || !parsed.success) return saved;
    return {
      success: parsed.data.success,
      contentItems: [{ type: 'inputText', text: JSON.stringify(saved) }],
    };
  }

  read({ id, offset = 0, search, grep, max_bytes }: z.output<typeof outputArgs>) {
    if (search && grep) return failure('Choose one literal search string.');
    const row = this.db
      .prepare('SELECT CAST(data AS BLOB) AS data FROM outputs WHERE id=? AND length(CAST(data AS BLOB))<=?')
      .get(id, MAX_SAVED_BYTES);
    if (!(row?.data instanceof Uint8Array))
      return failure('Unknown or expired output in this conversation. Only the last 20 are kept.');
    const data = Buffer.from(row.data).toString('utf8');
    const literal = search ?? grep;
    const start = boundary(data, Math.min(data.length, offset));
    const from = literal ? data.indexOf(literal, start) : start;
    if (from < 0) return { found: false };
    const text = page(data, from, max_bytes);
    return {
      text,
      offset: from,
      nextOffset: from + text.length < data.length ? from + text.length : null,
      characters: data.length,
      ...(literal ? { found: true, nextSearchOffset: from + literal.length } : {}),
    };
  }
}
