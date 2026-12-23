import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, type ZccDatabase } from '@zana-ai/zcc-db';
import { commitHostEventBatch } from './host-event-commit.js';
import { PersistentTerminalSessions } from './persistent-terminal-sessions.js';
import { registerProductTerminal, MAX_RETAINED_PRODUCT_TERMINALS } from './terminal-retention.js';
import type { ProductTerminalRecord } from './product-context.js';

const roots: string[] = [];
const databases: ZccDatabase[] = [];
function database() { const root = mkdtempSync(join(tmpdir(), 'zcc-terminal-persist-')); roots.push(root); const db = openDatabase(join(root, 'zcc.sqlite')); databases.push(db); return db; }
const row = (id = 'terminal'): ProductTerminalRecord => ({ id, hostId: 'host', daemonInstanceId: 'lifetime', projectId: 'project', cwd: '/repo', profile: 'shell', title: 'Shell', status: 'running', createdAt: 1 });
afterEach(() => { for (const db of databases.splice(0)) db.close(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
describe('durable product terminal ownership', () => {
  it('restores identity, output and lifecycle after reopening the database', () => {
    const db = database(); const sessions = new PersistentTerminalSessions(db);
    sessions.set('terminal', { ...row(), outputText: 'before restart\n', outputTruncated: true, outputEndOffset: 150 });
    const second = openDatabase(db.file); databases.push(second);
    const restored = new PersistentTerminalSessions(second);
    expect(restored.get('terminal')).toEqual(sessions.get('terminal'));
    restored.set('terminal', { ...restored.get('terminal')!, status: 'exited', finishedAt: 5, exitCode: 0 });
    expect(new PersistentTerminalSessions(db).get('terminal')).toMatchObject({ status: 'exited', daemonInstanceId: 'lifetime', outputText: 'before restart\n', outputEndOffset: 150 });
    expect(restored.delete('terminal')).toBe(true);
    expect(new PersistentTerminalSessions(db).size).toBe(0);
    restored.set('second', row('second')); restored.clear();
    expect(new PersistentTerminalSessions(db).size).toBe(0);
  });
  it('bounds both records and retained bytes and persists eviction', () => {
    const db = database(); const sessions = new PersistentTerminalSessions(db);
    for (let n = 0; n < MAX_RETAINED_PRODUCT_TERMINALS; n++) sessions.set(String(n), { ...row(String(n)), status: 'exited', createdAt: n });
    expect(() => sessions.set('overflow', row('overflow'))).toThrow('retention');
    registerProductTerminal(sessions, row('next'));
    expect(new PersistentTerminalSessions(db).has('0')).toBe(false);
    expect(() => sessions.set('next', { ...row('next'), outputText: 'abc', outputEndOffset: 2 })).toThrow('cursor');
    expect(() => sessions.set('next', { ...row('next'), outputText: 'a'.repeat(256 * 1024 + 1) })).toThrow('output');
    sessions.set('next', { ...row('next'), outputText: '\u0000'.repeat(256 * 1024) });
    expect(new PersistentTerminalSessions(db).get('next')?.outputText).toHaveLength(256 * 1024);
    expect(() => sessions.set('next', { ...row('next'), title: 'a'.repeat(2 * 1024 * 1024) })).toThrow('record');
    expect(() => sessions.set('next', row('wrong-id'))).toThrow('identity');
    expect(() => sessions.set('next', { ...row('next'), status: 'bogus' } as any)).toThrow();
  });
  it('refuses corrupt and oversized persisted registries instead of forgetting ownership', () => {
    const db = database(); const insert = db.sqlite.prepare('INSERT INTO product_terminal_sessions VALUES (?, ?)');
    insert.run('bad', '{'); expect(() => new PersistentTerminalSessions(db)).toThrow();
    db.sqlite.prepare('DELETE FROM product_terminal_sessions').run();
    for (let n = 0; n <= MAX_RETAINED_PRODUCT_TERMINALS; n++) insert.run(String(n), JSON.stringify(row(String(n))));
    expect(() => new PersistentTerminalSessions(db)).toThrow('retention');
  });
});

function pages(db: ZccDatabase, id = 'terminal') {
  return db.sqlite.prepare('SELECT start_offset, length(data) AS size FROM product_terminal_output_pages WHERE session_id = ? ORDER BY start_offset')
    .all(id) as { start_offset: number; size: number }[];
}

function inline(db: ZccDatabase, id = 'terminal') {
  const result = db.sqlite.prepare('SELECT record_json FROM product_terminal_sessions WHERE id = ?').get(id) as { record_json: string };
  return JSON.parse(result.record_json);
}

function withOutput(text: string, end = text.length): ProductTerminalRecord {
  return { ...row(), outputText: text, outputEndOffset: end };
}

describe('durable terminal pages', () => {
  it('opens a version 45 database without rewriting inline history and upgrades it on the next update', () => {
    const original = database();
    const old = withOutput('temp'.repeat(30_000));
    original.sqlite.exec('DROP TABLE product_terminal_output_pages; DELETE FROM runtime_schema_migrations WHERE version = 46');
    original.sqlite.prepare('INSERT INTO product_terminal_sessions VALUES (?, ?)').run(old.id, JSON.stringify(old));
    const db = openDatabase(original.file);
    databases.push(db);
    const sessions = new PersistentTerminalSessions(db);
    expect(sessions.get(old.id)).toEqual(old);
    expect(inline(db)).toEqual(old);
    expect(pages(db)).toEqual([]);
    const updated = withOutput(old.outputText + 'new');
    sessions.set(old.id, updated);
    expect(pages(db).length).toBeGreaterThan(0);
    expect(new PersistentTerminalSessions(original).get(old.id)).toEqual(updated);
  });

  it('restores all code units across page boundaries, including NUL, surrogate pairs and lone surrogates', () => {
    const db = database();
    const sessions = new PersistentTerminalSessions(db);
    const content = 'a'.repeat(8191) + '🚀' + '\0'.repeat(8190) + '😉' + '終\ud800';
    for (const end of [content.length, content.length + 1, 2 ** 40 + 31, Number.MAX_SAFE_INTEGER]) {
      const record = withOutput(content, end);
      sessions.set(record.id, record);
      const stored = inline(db);
      expect(stored.outputTruncated).toBe(true);
      expect(stored.outputText.length).toBeLessThanOrEqual(8193);
      expect(stored.outputText).not.toMatch(/^[\udc00-\udfff]/);
      expect(pages(db).length).toBeGreaterThan(0);
      const restored = new PersistentTerminalSessions(db).get(record.id)!;
      expect(restored).toEqual(record);
      expect(restored).not.toHaveProperty('_outputPrefix');
    }
    const edge = withOutput('🚀' + 'a'.repeat(8191), 16384);
    sessions.set(edge.id, edge);
    expect(pages(db)).toHaveLength(0);
    expect(new PersistentTerminalSessions(db).get(edge.id)).toEqual(edge);
  });

  it('retains at most 32 prefix pages and rewrites only changed pages when the window slides', () => {
    const db = database();
    const sessions = new PersistentTerminalSessions(db);
    const text = 'x'.repeat(256 * 1024);
    const first = withOutput(text);
    sessions.set(first.id, first);
    db.sqlite.exec(`
      CREATE TEMP TABLE page_writes (operation TEXT);
      CREATE TEMP TRIGGER count_inserts AFTER INSERT ON product_terminal_output_pages BEGIN INSERT INTO page_writes VALUES ('insert'); END;
      CREATE TEMP TRIGGER count_updates AFTER UPDATE ON product_terminal_output_pages BEGIN INSERT INTO page_writes VALUES ('update'); END;
      CREATE TEMP TRIGGER count_deletes AFTER DELETE ON product_terminal_output_pages BEGIN INSERT INTO page_writes VALUES ('delete'); END;
    `);
    const shifted = { ...withOutput(text.slice(1) + 'y', text.length + 1), outputTruncated: true };
    sessions.set(first.id, shifted);
    expect(pages(db)).toHaveLength(32);
    expect(db.sqlite.prepare('SELECT operation FROM page_writes ORDER BY operation').pluck().all()).toEqual(['insert', 'update']);
    expect(new PersistentTerminalSessions(db).get(first.id)).toEqual(shifted);
    db.sqlite.exec('DELETE FROM page_writes');
    sessions.set(first.id, { ...shifted, title: 'renamed' });
    expect(db.sqlite.prepare('SELECT * FROM page_writes').all()).toEqual([]);
    const latest = { ...withOutput('b'.repeat(13_000), 900_000), outputTruncated: true };
    sessions.set(first.id, latest);
    expect(pages(db).length).toBeLessThanOrEqual(2);
    expect(new PersistentTerminalSessions(db).get(first.id)).toEqual(latest);
    sessions.set(first.id, { ...latest, status: 'exited', exitCode: 0 });
    expect(pages(db)).toEqual([]);
    expect(inline(db)).toEqual(sessions.get(first.id));
  });

  it('replaces partial pages, retains a legacy inline record, and cascades eviction and clear', () => {
    const db = database();
    const sessions = new PersistentTerminalSessions(db);
    for (const length of [10_000, 10_100, 9_000, 9_500]) {
      const record = withOutput('x'.repeat(length), 10_100);
      sessions.set(record.id, record);
      expect(new PersistentTerminalSessions(db).get(record.id)).toEqual(record);
      expect(pages(db)).toHaveLength(1);
    }
    const legacy = { ...row(), outputText: 'z'.repeat(30_000) };
    sessions.set(legacy.id, legacy);
    expect(pages(db)).toHaveLength(0);
    expect(inline(db)).toEqual(legacy);
    const big = withOutput('t'.repeat(40_000));
    sessions.set(big.id, big);
    sessions.delete(big.id);
    expect(pages(db)).toEqual([]);
    sessions.set(big.id, big);
    sessions.clear();
    expect(pages(db)).toEqual([]);
  });

  it('prefers the readable tail if an older writer advances the cursor, without resurrecting a stale prefix', () => {
    const db = database();
    const sessions = new PersistentTerminalSessions(db);
    const record = withOutput('old'.repeat(5000));
    sessions.set(record.id, record);
    const oldWriter = inline(db);
    oldWriter.outputText += 'new';
    oldWriter.outputEndOffset += 3;
    db.sqlite.prepare('UPDATE product_terminal_sessions SET record_json=? WHERE id=?').run(JSON.stringify(oldWriter), record.id);
    const reopened = new PersistentTerminalSessions(db);
    const latest = reopened.get(record.id)!;
    expect(latest).toEqual({ ...withOutput(oldWriter.outputText, oldWriter.outputEndOffset), outputTruncated: true });
    reopened.set(record.id, latest);
    expect(pages(db)).toEqual([]);
  });

  it('aborts a failed page write atomically and restores the prior object after a failed receipt', () => {
    const db = database();
    const sessions = new PersistentTerminalSessions(db);
    const record = withOutput('before'.repeat(4000));
    const before = { ...record };
    sessions.set(record.id, record);
    db.sqlite.exec("CREATE TEMP TRIGGER fail_page BEFORE UPDATE ON product_terminal_output_pages BEGIN SELECT RAISE(ABORT, 'full'); END");
    expect(() => sessions.set(record.id, withOutput('other'.repeat(5000)))).toThrow('full');
    expect(sessions.get(record.id)).toBe(record);
    expect(new PersistentTerminalSessions(db).get(record.id)).toEqual(before);
    db.sqlite.exec('DROP TRIGGER fail_page');
    const apply = () => {
      record.outputText += 'next'.repeat(4000);
      record.outputEndOffset! += 16_000;
      sessions.set(record.id, record);
    };
    expect(() => commitHostEventBatch(db, sessions, () => { apply(); throw Error('receipt failed'); })).toThrow('receipt failed');
    expect(sessions.get(record.id)).toBe(record);
    expect(record).toEqual(before);
    expect(new PersistentTerminalSessions(db).get(record.id)).toEqual(before);
    commitHostEventBatch(db, sessions, apply);
    expect(new PersistentTerminalSessions(db).get(record.id)?.outputText).toBe(before.outputText + 'next'.repeat(4000));
  });

  it.each(['missing', 'gap', 'short', 'extra', 'cursor', 'truncation', 'suffix', 'descriptor'])('rejects corrupted persisted history (%s)', fault => {
    const db = database();
    const sessions = new PersistentTerminalSessions(db);
    const record = withOutput('text'.repeat(9000));
    sessions.set(record.id, record);
    const stored = inline(db);
    if (fault === 'missing') db.sqlite.exec('DELETE FROM product_terminal_output_pages');
    if (fault === 'gap') db.sqlite.exec('DELETE FROM product_terminal_output_pages WHERE start_offset=8192');
    if (fault === 'short') db.sqlite.exec('UPDATE product_terminal_output_pages SET data=zeroblob(8) WHERE start_offset=0');
    if (fault === 'extra') db.sqlite.exec("INSERT INTO product_terminal_output_pages VALUES ('terminal', 90000, zeroblob(2))");
    if (fault === 'cursor') stored.outputEndOffset--;
    if (fault === 'truncation') stored._outputPrefix.truncated = 'no';
    if (fault === 'suffix') stored.outputText = '';
    if (fault === 'descriptor') stored._outputPrefix = null;
    db.sqlite.prepare('UPDATE product_terminal_sessions SET record_json=?').run(JSON.stringify(stored));
    expect(() => new PersistentTerminalSessions(db)).toThrow('Invalid persisted terminal output pages');
  });

  it('applies the original record size and storage marker checks to paged writes', () => {
    const db = database();
    const sessions = new PersistentTerminalSessions(db);
    const record = withOutput('\0'.repeat(256 * 1024));
    expect(() => sessions.set(record.id, { ...record, title: 'x'.repeat(600_000) })).toThrow('record');
    expect(() => sessions.set(record.id, Object.assign(record, { _outputPrefix: {} }))).toThrow('Reserved');
    expect(sessions.size).toBe(0);
  });
});
