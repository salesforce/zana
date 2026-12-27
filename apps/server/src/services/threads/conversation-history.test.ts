import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as historyWorker from './history-query-worker.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conversationHistoryQuery, visibleConversationThreadsById, openDatabase, upsertHost, setConversationProviderThreadId, createEnvironment, createConversationThread, archiveConversationThread, appendConversationThreadEvent, type ZccDatabase } from '@zana-ai/zcc-db';
import { conversationHistory, conversationHistoryAsync, THREAD_HISTORY_PAGE_SIZE } from './conversation-history.js';

let db: ZccDatabase;
let dir: string;
let hostId: string;
let environmentId: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'history-db-'));
  db = openDatabase(join(dir, 'test.sqlite'));
  hostId = upsertHost(db, { name: 'test', hostKeyHash: 'h'.repeat(64) }).id;
  environmentId = createEnvironment(db, { projectId: 'p', hostId, path: dir, workspaceProvisionType: 'unmanaged', status: 'ready' }).id;
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
const create = (title = 'A conversation', projectId = 'p', visibility: 'visible' | 'hidden' = 'visible') => {
  const thread = createConversationThread(db, { projectId, hostId, environmentId, providerId: 'codex', title, visibility });
  setConversationProviderThreadId(db, thread.id, 'native');
  return thread;
};

it('lists archived and active conversations, preserves project scope and excludes hidden runs', () => {
  const one = create(); const two = create('archived'); archiveConversationThread(db, two.id);
  create('other', 'other'); create('secret', 'p', 'hidden');
  expect(conversationHistory(db, { projectId: 'p' }).rows.map((r) => r.id).sort()).toEqual([one.id, two.id].sort());
  expect(conversationHistory(db, { archived: 'archived' }).rows.map((r) => r.id)).toEqual([two.id]);
  expect(conversationHistory(db, { archived: 'active', projectId: 'p' }).rows.map((r) => r.id)).toEqual([one.id]);
  expect(conversationHistory(db, { projectId: 'unknown' }).rows).toEqual([]);
  expect(conversationHistory(db, { archived: 'archived' }).rows[0]).toMatchObject({ hostId, createdAt: two.createdAt, originPluginId: null });
});

it('searches titles and conversation messages, with literal SQL wildcard characters', () => {
  const thread = create('100%_complete');
  appendConversationThreadEvent(db, { threadId: thread.id, type: 'client/turn/requested', payload: { prompt: ['remember the orange bird'] } });
  appendConversationThreadEvent(db, { threadId: thread.id, type: 'item/completed', payload: { event: { item: { type: 'agentMessage', text: 'violet elephant' } } } });
  const notice = appendConversationThreadEvent(db, { threadId: thread.id, type: 'system/plugin/message', payload: { text: 'Stretch break' } });
  expect(conversationHistory(db, { query: 'stretch' }).rows[0]?.matchingMessage).toEqual({ sequence: notice.sequence, text: 'Stretch break' });
  const other = create('other');
  appendConversationThreadEvent(db, { threadId: other.id, type: 'item/completed', payload: { event: { item: { type: 'commandExecution', command: 'orange bird' } } } });
  for (const query of ['%_', 'ORANGE bird', 'violet elephant']) expect(conversationHistory(db, { query }).rows.map((r) => r.id)).toEqual([thread.id]);
  expect(conversationHistory(db, { query: "' OR 1=1 --" }).rows).toEqual([]);
  expect(conversationHistory(db, { query: '   ' }).rows).toHaveLength(2);
});

it('paginates all saved threads instead of stopping at the live roster cap', () => {
  for (let i = 0; i < THREAD_HISTORY_PAGE_SIZE + 3; i++) create(String(i));
  const first = conversationHistory(db, {});
  expect(first.rows).toHaveLength(THREAD_HISTORY_PAGE_SIZE);
  const next = conversationHistory(db, { offset: first.nextOffset });
  expect(next.rows).toHaveLength(3); expect(next.nextOffset).toBeUndefined();
  expect(new Set([...first.rows, ...next.rows].map((r) => r.id)).size).toBe(THREAD_HISTORY_PAGE_SIZE + 3);
  expect(conversationHistory(db, { offset: -4 })).toEqual(first);
  expect(conversationHistory(db, { offset: NaN })).toEqual(first);
});

it('keeps unavailable conversations readable and explains why they cannot continue', () => {
  const thread = create();
  expect(conversationHistory(db, {}).rows[0].unavailableReason).toBeUndefined();
  db.sqlite.prepare('UPDATE environments SET status = ? WHERE id = ?').run('destroyed', environmentId);
  expect(conversationHistory(db, {}).rows[0].unavailableReason).toContain('environment');
  db.sqlite.prepare('UPDATE environments SET status = ? WHERE id = ?').run('ready', environmentId);
  db.sqlite.prepare('UPDATE threads SET provider_thread_id = NULL WHERE id = ?').run(thread.id);
  // Legacy provider identities can be recovered from events during restore.
  expect(conversationHistory(db, {}).rows[0].unavailableReason).toBeUndefined();
});


it('worker search preserves filtering, labels, pagination and literal wildcard behavior', async () => {
  for (let i = 0; i < 43; i++) create('search %_ ' + i);
  const hidden = create('search %_ hidden', 'p', 'hidden');
  const providers = [{ id: 'codex', displayName: 'Codex' }];
  for (const query of [{ query: '%_', projectId: 'p' }, { query: '%_', offset: 40 }, { query: 'no-such-result' }, {}]) {
    expect(await conversationHistoryAsync(db, query, providers)).toEqual(conversationHistory(db, query, providers));
  }
  expect((await conversationHistoryAsync(db, { query: '%_' })).rows.map(row => row.id)).not.toContain(hidden.id);
});
it('a full-text miss over growing history runs without blocking other timers', async () => {
  const thread = create('history volume');
  const payload = { event: { item: { type: 'assistantMessage', text: 'existing '.repeat(500) } } };
  db.transaction(() => { for (let i = 0; i < 5000; i++) appendConversationThreadEvent(db, { threadId: thread.id, type: 'item/completed', payload }); });
  // Verify the actual worker boundary and event-loop progress. Counting
  // millisecond intervals also measures how often CI schedules this process.
  const worker = vi.spyOn(historyWorker, 'historyQueryWorker');
  try {
    const query = { query: 'absent-search-needle' };
    const { sql, params } = conversationHistoryQuery(query);
    const result = conversationHistoryAsync(db, query);
    expect(worker).toHaveBeenCalledWith(db.file, sql, params);
    const tick = new Promise(resolve => setImmediate(() => resolve('tick')));
    expect(await Promise.race([result, tick])).toBe('tick');
    expect((await result).rows).toEqual([]);
  } finally {
    worker.mockRestore();
  }
});

it('ranks title matches first and returns bounded human message context with a sequence link', async () => {
 const title=create('violet title'); const body=create('more recent');
 const event=appendConversationThreadEvent(db,{threadId:body.id,type:'item/completed',payload:{event:{item:{type:'assistantMessage',text:'x'.repeat(400)+'violet '+ 'y'.repeat(400)}}}});
 const page=await conversationHistoryAsync(db,{query:'violet'});
 expect(page.rows.map(row=>row.id)).toEqual([title.id,body.id]); expect(page.rows[1].matchingMessage?.sequence).toBe(event.sequence);
 expect(page.rows[1].matchingMessage?.text).toContain('violet'); expect(page.rows[1].matchingMessage!.text.length).toBeLessThan(250);
});

it('uses the existing completed-item index and picks the latest bounded message across event types', async () => {
  const thread = create('messages');
  const add = (type: string, payload: object) => appendConversationThreadEvent(db, { threadId: thread.id, type, payload });
  add('client/turn/requested', { prompt: 'match in a request' });
  add('system/plugin/message', { text: 'match in a notification' });
  const latest = add('item/completed', { item: { type: 'userMessage', text: 'match in a reply' } });
  add('item/completed', { event: { item: { type: 'commandExecution', aggregatedOutput: 'match in a tool' } } });
  add('system/plugin/message', { text: 'match only-large ' + 'x'.repeat(262144) });
  const query = { query: 'match', projectId: 'p' };
  const { sql, params } = conversationHistoryQuery(query);
  const plan = db.sqlite.prepare('EXPLAIN QUERY PLAN ' + sql).all(...params) as { detail: string }[];
  expect(plan.some(row => row.detail.includes('thread_events_completed_identity_idx'))).toBe(true);
  const page = await conversationHistoryAsync(db, query);
  expect(page.rows[0]?.matchingMessage).toEqual({ sequence: latest.sequence, text: 'match in a reply' });
  const large = conversationHistory(db, { query: 'only-large' }).rows;
  expect(large.map(row => row.id)).toEqual([thread.id]);
  expect(large[0]).not.toHaveProperty('matchingMessage');
  expect(conversationHistory(db, { query: 'in a tool' }).rows).toEqual([]);
});

it('paginates ranked message hits without duplicating title matches or changing tie order', () => {
  const ids: string[] = [];
  db.transaction(() => {
    for (let i = 0; i < THREAD_HISTORY_PAGE_SIZE + 4; i++) {
      const thread = create(i % 2 ? 'zebra' : 'elsewhere');
      ids.push(thread.id);
      appendConversationThreadEvent(db, { threadId: thread.id, type: 'item/completed',
        payload: { item: { type: 'assistantMessage', text: 'zebra in a message' } } });
    }
    db.sqlite.exec('UPDATE threads SET updated_at = 10');
  });
  const first = conversationHistory(db, { query: 'zebra' });
  const next = conversationHistory(db, { query: 'zebra', offset: first.nextOffset });
  expect(first.nextOffset).toBe(THREAD_HISTORY_PAGE_SIZE);
  expect(next.nextOffset).toBeUndefined();
  const ranked = [1, 0].flatMap(parity => ids.filter((_, i) => i % 2 === parity).sort().reverse());
  expect([...first.rows, ...next.rows].map(row => row.id)).toEqual(ranked);
});

it('rechecks hidden, removed and out-of-project rows when hydrating a ranked history batch', () => {
  const first = create('first');
  const archived = create('archived');
  archiveConversationThread(db, archived.id);
  const hidden = create('internal', 'p', 'hidden');
  const other = create('another project', 'other');
  const ids = [archived.id, hidden.id, 'removed', other.id, first.id];
  expect(visibleConversationThreadsById(db, ids, 'p').map(row => row.id)).toEqual([archived.id, first.id]);
  expect(visibleConversationThreadsById(db, ids).map(row => row.id)).toEqual([archived.id, other.id, first.id]);
  expect(visibleConversationThreadsById(db, [])).toEqual([]);
});

it('loads bounded visible response excerpts on request without exposing prompts, reasoning or tool output', async () => {
  const a = create(), b = create(), c = create('notice'), hidden = create('internal', 'p', 'hidden');
  const add = (id: string, item: object) => appendConversationThreadEvent(db, { threadId: id, type: 'item/completed', payload: { event: { item } } });
  add(a.id, { type: 'agentMessage', text: 'First' });
  add(a.id, { type: 'assistantMessage', text: 'Final\n\nanswer ' + 'x'.repeat(200) });
  add(a.id, { type: 'agentMessage', text: 'Internal', phase: 'commentary' });
  add(a.id, { type: 'commandExecution', text: 'Internal' });
  add(b.id, { type: 'userMessage', text: 'Internal' });
  add(hidden.id, { type: 'agentMessage', text: 'Internal' });
  appendConversationThreadEvent(db, { threadId: c.id, type: 'system/plugin/message', payload: { text: 'Update available' } });
  const normal = conversationHistory(db, {});
  expect(normal.rows.some(row => row.preview)).toBe(false);
  const { rows } = await conversationHistoryAsync(db, { includePreview: true, archived: 'active' });
  expect(rows.map(row => row.id)).toEqual(normal.rows.map(row => row.id));
  expect(rows.find(row => row.id === a.id)?.preview).toMatch(/^Final answer x{146}$/);
  expect(rows.find(row => row.id === b.id)?.preview).toBeUndefined();
  expect(rows.find(row => row.id === c.id)?.preview).toBe('Update available');
  expect(JSON.stringify(rows)).not.toContain('Internal');
});
