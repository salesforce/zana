import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createConversationThread, createEnvironment, openDatabase, upsertHost, type ZccDatabase } from '@zana-ai/zcc-db';
import { cachedConversationOutline, OUTLINE_CACHE_BYTES, OUTLINE_CACHE_ENTRIES, SEARCH_TEXT_CACHE_BYTES, SEARCH_TEXT_CACHE_ENTRIES } from './conversation-outline-cache.js';

const homes: string[] = [];
const databases: ZccDatabase[] = [];
function database(path?: string) {
  if (!path) { const home = mkdtempSync(join(tmpdir(), 'zcc-outline-cache-')); homes.push(home); path = join(home, 'db.sqlite'); }
  const db = openDatabase(path); databases.push(db); return { db, path };
}
afterEach(() => { databases.splice(0).forEach(db => db.close()); homes.splice(0).forEach(home => rmSync(home, { recursive: true, force: true })); });
const result = (preview = 'Hello') => ({ maxSeq: 2, items: [{ id: 'message', role: 'assistant' as const, preview, attachmentSummary: null }] });

it('reuses unchanged snapshots without sharing mutable responses', () => {
  const { db } = database(); const project = vi.fn(() => result());
  const first = cachedConversationOutline(db, 'thread', 'context', project);
  first.items[0]!.preview = 'changed by caller';
  const second = cachedConversationOutline(db, 'thread', 'context', project);
  expect(second.items[0]!.preview).toBe('Hello'); second.items.length = 0;
  expect(cachedConversationOutline(db, 'thread', 'context', project)).toEqual(result());
  expect(project).toHaveBeenCalledTimes(1);
});

function transcriptFixture() {
  const { db, path } = database();
  const host = upsertHost(db, { name: 'test', hostKeyHash: 'h'.repeat(64) });
  const environment = createEnvironment(db, { projectId: 'project', hostId: host.id });
  const create = (id: string) => createConversationThread(db, {
    id, projectId: 'project', hostId: host.id, environmentId: environment.id, providerId: 'fake'
  });
  create('thread');
  create('other');
  const external = database(path).db;
  const insert = (writer: ZccDatabase, key: string, seq: number) => writer.sqlite
    .prepare(`INSERT INTO thread_events(id, thread_id, sequence, type, payload, created_at)
      VALUES (?, ?, ?, 'turn/completed', '{}', 1)`).run(key + '-' + seq, key, seq);
  return { db, external, insert, create };
}

it('reuses both buckets across unrelated writes and invalidates interior edits and deletions from other connections', () => {
  const { db, external, insert } = transcriptFixture();
  const project = vi.fn(() => result());
  const texts = vi.fn(() => ['message']);
  const read = () => {
    cachedConversationOutline(db, 'thread', 'context', project);
    cachedConversationOutline(db, 'thread', 'context', texts, 'search-text');
  };
  insert(db, 'thread', 1);
  insert(db, 'thread', 3);
  read();
  insert(db, 'other', 1);
  insert(external, 'other', 2);
  read();
  expect(project).toHaveBeenCalledTimes(1);
  expect(texts).toHaveBeenCalledTimes(1);
  insert(external, 'thread', 2);
  read();
  external.sqlite.exec(`UPDATE thread_events SET payload='{"edited":true}' WHERE id='thread-2'`);
  read();
  external.sqlite.exec("DELETE FROM thread_events WHERE id='thread-1'");
  read();
  insert(db, 'thread', 4);
  read();
  expect(project).toHaveBeenCalledTimes(5);
  expect(texts).toHaveBeenCalledTimes(5);
});

it('invalidates both sides of an event move and distinguishes rollback and recreated thread IDs', () => {
  const { db, external, insert, create } = transcriptFixture();
  const project = vi.fn(() => result());
  const read = (key = 'thread') => cachedConversationOutline(db, key, 'context', project);
  insert(db, 'thread', 1);
  read();
  read('other');
  external.sqlite.exec("UPDATE thread_events SET thread_id='other' WHERE id='thread-1'");
  read();
  read('other');
  expect(project).toHaveBeenCalledTimes(4);
  expect(() => db.transaction(() => {
    insert(db, 'thread', 2);
    read();
    throw Error('rollback');
  })).toThrow('rollback');
  insert(db, 'thread', 2);
  read();
  expect(project).toHaveBeenCalledTimes(6);
  db.sqlite.exec("DELETE FROM threads WHERE id='thread'");
  create('thread');
  read();
  expect(project).toHaveBeenCalledTimes(7);
});

it('detects an external rewind and replacement at the same sequence, even when the last ID also matches', () => {
  const { db, external, insert, create } = transcriptFixture();
  const project = vi.fn(() => result());
  const read = () => cachedConversationOutline(db, 'thread', 'context', project);
  insert(db, 'thread', 1);
  read();
  external.sqlite.exec("DELETE FROM thread_events WHERE id='thread-1'");
  insert(external, 'thread', 1);
  read();
  expect(project).toHaveBeenCalledTimes(2);
  external.sqlite.exec(`INSERT OR REPLACE INTO thread_events(id, thread_id, sequence, type, payload, created_at)
    VALUES ('thread-1', 'thread', 1, 'turn/completed', '{"changed":true}', 2)`);
  read();
  expect(project).toHaveBeenCalledTimes(3);
  db.sqlite.exec("DELETE FROM threads WHERE id='thread'");
  create('thread');
  insert(db, 'thread', 1);
  read();
  expect(project).toHaveBeenCalledTimes(4);
});

it('invalidates the source of a cross-thread replacement even when its tip stays fixed', () => {
  const { db, external, insert } = transcriptFixture();
  insert(db, 'thread', 1);
  insert(db, 'thread', 2);
  const project = vi.fn(() => result());
  cachedConversationOutline(db, 'thread', 'context', project);
  external.sqlite.exec(`INSERT OR REPLACE INTO thread_events(id, thread_id, sequence, type, payload, created_at)
    VALUES ('thread-1', 'other', 1, 'turn/completed', '{}', 2)`);
  cachedConversationOutline(db, 'thread', 'context', project);
  expect(project).toHaveBeenCalledTimes(2);
});

it('isolates databases, threads and changing projection context', () => {
  const first = database().db; const second = database().db;
  const project = vi.fn(() => result());
  cachedConversationOutline(first, 'thread', 'context', project);
  cachedConversationOutline(second, 'thread', 'context', project);
  cachedConversationOutline(first, 'other', 'context', project);
  cachedConversationOutline(first, 'thread', 'new provider policy', project);
  expect(project).toHaveBeenCalledTimes(4);
});

it('propagates projection failures and recovers without returning a stale snapshot', () => {
  const { db } = database();
  cachedConversationOutline(db, 'thread', 'context', () => result());
  expect(() => cachedConversationOutline(db, 'thread', 'changed', () => { throw new Error('projection failed'); })).toThrow('projection failed');
  expect(cachedConversationOutline(db, 'thread', 'changed', () => result('Recovered'))).toEqual(result('Recovered'));
});

it('evicts least recently used entries at the count limit', () => {
  const { db } = database(); const project = vi.fn(() => result());
  for (let index = 0; index < OUTLINE_CACHE_ENTRIES; index++) cachedConversationOutline(db, String(index), 'context', project);
  cachedConversationOutline(db, '0', 'context', project);
  cachedConversationOutline(db, 'extra', 'context', project);
  cachedConversationOutline(db, '0', 'context', project);
  expect(project).toHaveBeenCalledTimes(OUTLINE_CACHE_ENTRIES + 1);
  cachedConversationOutline(db, '1', 'context', project);
  expect(project).toHaveBeenCalledTimes(OUTLINE_CACHE_ENTRIES + 2);
});

it('bounds aggregate bytes and does not retain oversized replacements', () => {
  const { db } = database(); const project = vi.fn(() => result('x'.repeat(OUTLINE_CACHE_BYTES / 2)));
  cachedConversationOutline(db, 'a', 'context', project);
  cachedConversationOutline(db, 'b', 'context', project);
  cachedConversationOutline(db, 'a', 'context', project);
  expect(project).toHaveBeenCalledTimes(3);
  const huge = vi.fn(() => result('界'.repeat(OUTLINE_CACHE_BYTES)));
  cachedConversationOutline(db, 'a', 'large', huge);
  cachedConversationOutline(db, 'a', 'large', huge);
  expect(huge).toHaveBeenCalledTimes(2);
  cachedConversationOutline(db, 'small', 'context', () => result());
  expect(cachedConversationOutline(db, 'small', 'context', () => { throw Error('should reuse'); })).toEqual(result());
});

it('keeps search texts in their own bucket, shared rather than cloned, never evicting outlines', () => {
  const { db } = database(); const outline = vi.fn(() => result());
  cachedConversationOutline(db, 'thread', 'context', outline);
  // Texts above the outline byte cap are still cached, and filling the
  // search-text bucket past its entry cap leaves the outline cached.
  const texts = vi.fn(() => [{ id: 'message', seq: 1, text: 'x'.repeat(OUTLINE_CACHE_BYTES) }]);
  for (let index = 0; index <= SEARCH_TEXT_CACHE_ENTRIES; index++) cachedConversationOutline(db, String(index), 'context', texts, 'search-text');
  expect(texts).toHaveBeenCalledTimes(SEARCH_TEXT_CACHE_ENTRIES + 1);
  expect(cachedConversationOutline(db, 'thread', 'context', outline)).toEqual(result());
  expect(outline).toHaveBeenCalledTimes(1);
  // Hits return the stored value itself; the oldest entry was evicted.
  const last = String(SEARCH_TEXT_CACHE_ENTRIES);
  expect(cachedConversationOutline(db, last, 'context', texts, 'search-text')).toBe(texts.mock.results.at(-1)!.value);
  cachedConversationOutline(db, '0', 'context', texts, 'search-text');
  expect(texts).toHaveBeenCalledTimes(SEARCH_TEXT_CACHE_ENTRIES + 2);
  // The same key in the other bucket does not collide, and the byte cap still applies.
  const huge = vi.fn(() => [{ id: 'message', seq: 1, text: 'x'.repeat(SEARCH_TEXT_CACHE_BYTES) }]);
  cachedConversationOutline(db, 'thread', 'context', huge, 'search-text');
  cachedConversationOutline(db, 'thread', 'context', huge, 'search-text');
  expect(huge).toHaveBeenCalledTimes(2);
  expect(outline).toHaveBeenCalledTimes(1);
});
