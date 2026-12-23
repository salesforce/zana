import type { ZccDatabase } from '@zana-ai/zcc-db';
import type { ProductTerminalRecord } from './product-context.js';
import { PRODUCT_TERMINAL_OUTPUT_MAX_BYTES } from './terminal-output-buffer.js';

// Cursor offsets count JS string units. Fixed boundaries keep complete pages
// stable when the head moves. UTF-16LE BLOBs preserve NULs and split surrogates.
const PAGE = 8192;
const MAX_PAGES = Math.ceil(PRODUCT_TERMINAL_OUTPUT_MAX_BYTES / PAGE);
const MAX_JSON_BYTES = 2 * 1024 * 1024;

function pageStart(offset: number) {
  return offset - offset % PAGE;
}

function prefixEnd(text: string, end: number) {
  const start = end - text.length;
  const split = pageStart(end - 1);
  const code = text.charCodeAt(split - start);
  // Leave a whole surrogate pair in the independently readable inline suffix.
  return code >= 0xdc00 && code <= 0xdfff ? split - 1 : split;
}

interface Prefix {
  start: number;
  end: number;
  truncated?: boolean;
}

function checkedJson(record: ProductTerminalRecord, prefix?: Prefix): string {
  const json = JSON.stringify(prefix ? { ...record, _outputPrefix: prefix } : record);
  if (Buffer.byteLength(json) > MAX_JSON_BYTES) throw new Error('Terminal record exceeds retention limit');
  return json;
}

export function terminalOutputPages(db: ZccDatabase) {
  const upsert = db.sqlite.prepare(`INSERT INTO product_terminal_sessions(id, record_json) VALUES (?, ?)
    ON CONFLICT(id) DO UPDATE SET record_json = excluded.record_json`);
  const write = db.sqlite.prepare(`INSERT INTO product_terminal_output_pages(session_id, start_offset, data) VALUES (?, ?, ?)
    ON CONFLICT(session_id, start_offset) DO UPDATE SET data = excluded.data WHERE data <> excluded.data`);
  const prune = db.sqlite.prepare(`DELETE FROM product_terminal_output_pages
    WHERE session_id = ? AND (start_offset < ? OR start_offset >= ?)`);
  const read = db.sqlite.prepare(`SELECT start_offset, data FROM product_terminal_output_pages
    WHERE session_id = ? ORDER BY start_offset LIMIT ?`);

  function save(id: string, record: ProductTerminalRecord) {
    const text = record.outputText;
    const end = record.outputEndOffset;
    // Keep a complete ordinary row for short outputs, legacy cursors and
    // completed sessions. A lifecycle update may replace a whole record.
    if (!text || text.length <= PAGE + 1 || end === undefined || record.status === 'exited') {
      upsert.run(id, checkedJson(record));
      prune.run(id, 0, 0);
      return;
    }

    const start = end - text.length;
    const split = prefixEnd(text, end);
    const suffix = { ...record, outputText: text.slice(split - start), outputTruncated: true };
    const json = checkedJson(suffix, { start, end, truncated: record.outputTruncated });
    // Check the original size only when even maximal JSON escaping could
    // approach the existing limit. Avoid serializing a hot 256 KiB history.
    if (Buffer.byteLength(json) + (split - start) * 6 > MAX_JSON_BYTES) checkedJson(record);
    upsert.run(id, json);
    prune.run(id, pageStart(start), split);
    for (let at = start; at < split;) {
      const next = Math.min(split, pageStart(at) + PAGE);
      write.run(id, pageStart(at), Buffer.from(text.slice(at - start, next - start), 'utf16le'));
      at = next;
    }
  }

  function restore(id: string, json: string) {
    const row = JSON.parse(json);
    if (!row || typeof row !== 'object' || !Object.hasOwn(row, '_outputPrefix')) return row;
    const { _outputPrefix: prefix, ...record } = row;
    const invalid = () => new Error('Invalid persisted terminal output pages');
    if (!prefix || !Number.isSafeInteger(prefix.start) || !Number.isSafeInteger(prefix.end)
        || prefix.start < 0 || prefix.end <= prefix.start || prefix.end - prefix.start > PRODUCT_TERMINAL_OUTPUT_MAX_BYTES
        || (prefix.truncated !== undefined && typeof prefix.truncated !== 'boolean')
        || typeof record.outputText !== 'string' || record.outputTruncated !== true
        || !Number.isSafeInteger(record.outputEndOffset) || record.outputEndOffset < prefix.end) throw invalid();
    // A downgraded writer can preserve unknown fields but append to its inline
    // suffix. Never graft the old prefix back onto a newer cursor.
    if (record.outputEndOffset > prefix.end) return record;
    if (!record.outputText.length || record.outputText.length > PAGE + 1) throw invalid();
    const limit = prefix.end - record.outputText.length;
    const parts: string[] = [];
    let at = prefix.start;
    const pages = read.all(id, MAX_PAGES + 1) as { start_offset: number; data: Buffer }[];
    if (!pages.length || pages.length > MAX_PAGES) throw invalid();
    for (const page of pages) {
      if (page.start_offset !== pageStart(at) || !Buffer.isBuffer(page.data)) throw invalid();
      const next = Math.min(limit, pageStart(at) + PAGE);
      if (page.data.length !== 2 * (next - at)) throw invalid();
      parts.push(page.data.toString('utf16le'));
      at = next;
    }
    if (at !== limit) throw invalid();
    record.outputText = parts.join('') + record.outputText;
    if (prefixEnd(record.outputText, prefix.end) !== limit) throw invalid();
    if (prefix.truncated === undefined) delete record.outputTruncated;
    else record.outputTruncated = prefix.truncated;
    if (Buffer.byteLength(json) + (limit - prefix.start) * 6 > MAX_JSON_BYTES) checkedJson(record);
    return record;
  }

  return { save: db.sqlite.transaction(save), restore };
}
