import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  createConversationThread,
  ensureServerPlacementHost,
  getConversationThread,
  openDatabase,
  SERVER_PLACEMENT_HOST_ID,
} from '@zana-ai/zcc-db';
import type { ProductHttpContext } from '../../http/product-context.js';
import { callProjectOverview } from './server-project-sdk.js';
let ctx: ProductHttpContext, dir: string;
const thread = () => getConversationThread(ctx.db, 'current')!;
function check(method: string, args?: unknown) {
  const out = callProjectOverview(ctx, thread(), { method, args }, new AbortController().signal);
  return out.success ? JSON.parse((out.contentItems[0] as { text: string }).text) : null;
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zh-project-'));
  const db = openDatabase(join(dir, 'state.sqlite'));
  ensureServerPlacementHost(db);
  ctx = {
    db,
    toProjects: () => [{ id: 'a', name: 'Demo', path: '/private' }],
  } as unknown as ProductHttpContext;
  const create = (id: string, projectId: string, hidden = false) =>
    createConversationThread(db, {
      id,
      projectId,
      providerId: 'demo',
      hostId: SERVER_PLACEMENT_HOST_ID,
      environmentId: null,
      status: 'idle',
      title: id,
      visibility: hidden ? 'hidden' : 'visible',
    });
  create('current', 'a');
  create('example', 'a');
  create('foreign', 'b');
  create('invisible', 'a', true);
  create('archived', 'a');
  db.sqlite.prepare("UPDATE threads SET archived_at=42 WHERE id='archived'").run();
});
afterEach(() => {
  ctx.db.close();
  rmSync(dir, { recursive: true, force: true });
});
it('lists names and help schemas without execution, and exposes only current project metadata', () => {
  expect(check('self')).toEqual({ threadId: 'current', projectId: 'a', providerId: 'demo' });
  expect(check('projects.get')).toEqual({ id: 'a', name: 'Demo' });
  expect(check('help')).toContain('threads');
  expect(check('help', 'threads')).toContain('threads.search');
  expect(check('help', 'threads.get')).toMatchObject({
    method: 'threads.get',
    inputSchema: { type: 'object' },
  });
  expect(check('help', {})).toBeNull();
});
it('scopes every search, lookup and count to visible threads and paginates deterministically', () => {
  const first = check('threads.list', { limit: 1 });
  expect(first.threads).toHaveLength(1);
  expect(first.hasMore).toBe(true);
  const next = check('threads.list', { limit: 1, before: first.next });
  expect(next.hasMore).toBe(false);
  expect([first.threads[0].id, next.threads[0].id].sort()).toEqual(['current', 'example']);
  expect(check('threads.search', { query: 'EXAMP' }).threads.map((t: { id: string }) => t.id)).toEqual([
    'example',
  ]);
  expect(check('threads.count')).toEqual({ groups: { idle: 2 }, total: 2, truncated: false });
  expect(check('threads.get', { id: 'current' }).title).toBe('current');
  for (const id of ['archived', 'foreign', 'invisible', randomUUID()])
    expect(check('threads.get', { id })).toBeNull();
  for (const args of [
    { limit: 0 },
    { limit: 101 },
    { allProjects: true },
    { projectId: 'b' },
    { includeHidden: true },
  ])
    expect(check('threads.list', args)).toBeNull();
  expect(check('threads.send')).toBeNull();
  expect(callProjectOverview(ctx, thread(), { method: 'self' }, AbortSignal.abort()).success).toBe(false);
  expect(
    callProjectOverview(
      ctx,
      { ...thread(), projectId: 'b' },
      { method: 'self' },
      new AbortController().signal,
    ).success,
  ).toBe(false);
});
it('bounds growth and marks incomplete counts', () => {
  ctx.db.transaction(() => {
    for (let i = 0; i < 505; i++)
      createConversationThread(ctx.db, {
        id: randomUUID(),
        projectId: 'a',
        providerId: 'demo',
        hostId: SERVER_PLACEMENT_HOST_ID,
        environmentId: null,
        status: 'idle',
      });
  });
  expect(check('threads.count')).toMatchObject({ total: 500, truncated: true });
  expect(check('threads.search', { query: 'no-match' })).toMatchObject({
    hasMore: true,
    threads: [],
    next: { id: expect.any(String) },
  });
});

it('scopes child summaries and answer history to current parentage and live text consent', () => {
  const db = ctx.db.sqlite;
  db.prepare("UPDATE threads SET parent_thread_id='current',status='active' WHERE id='example'").run();
  expect(check('threads.children').threads.map((t: { id: string }) => t.id)).toEqual(['example']);
  expect(check('threads.listRunning').threads).toHaveLength(1);
  expect(check('threads.sections')).toMatchObject({
    sections: [{ providerId: 'demo', count: 2 }],
    truncated: false,
  });
  expect(check('threads.childSummary', { id: 'example' })).toMatchObject({
    id: 'example',
    status: 'active',
  });
  expect(check('threads.childSummary', { id: 'current' })).toBeNull();
  expect(check('threads.backgroundTasks', { id: 'example' })).toEqual({ jobs: [], truncated: false });
  const insert = db.prepare(
    'INSERT INTO thread_events (id,thread_id,sequence,type,payload,created_at) VALUES (?,?,?,?,?,?)',
  );
  insert.run('one', 'example', 1, 'turn/started', '{}', 1);
  insert.run(
    'two',
    'example',
    2,
    'item/completed',
    JSON.stringify({ item: { type: 'agentMessage', text: 'Earlier' } }),
    2,
  );
  insert.run(
    'three',
    'example',
    3,
    'item/completed',
    JSON.stringify({ item: { type: 'tool', text: 'hidden' } }),
    3,
  );
  insert.run(
    'four',
    'example',
    4,
    'item/completed',
    JSON.stringify({
      event: { item: { type: 'agentMessage', text: 'Bearer testcredential ' + 'x'.repeat(5000) } },
    }),
    4,
  );
  insert.run('five', 'example', 5, 'turn/completed', '{}', 5);
  expect(check('threads.conversationOutline', { id: 'example' }).turns).toHaveLength(2);
  expect(check('threads.output', { id: 'example' })).toBeNull();
  expect(check('help', 'threads')).not.toContain('threads.output');
  let allowThreadOutput = true;
  ctx.plugins = {
    getSettings: () => ({ values: { allowThreadOutput } }),
  } as unknown as ProductHttpContext['plugins'];
  const first = check('threads.output', { id: 'example', limit: 1 });
  expect(first.messages[0].text).toContain('[redacted]');
  expect(first.messages[0].truncated).toBe(true);
  expect(check('threads.output', { id: 'current', before: first.next })).toBeNull();
  expect(check('threads.output', { id: 'example', before: first.next }).messages[0].text).toBe('Earlier');
  expect(
    check('threads.search', { query: 'example', before: check('threads.list', { limit: 1 }).next }),
  ).toBeNull();
  allowThreadOutput = false;
  expect(check('threads.output', { id: 'example' })).toBeNull();
  db.prepare("UPDATE threads SET parent_thread_id=NULL WHERE id='example'").run();
  for (const method of [
    'threads.childSummary',
    'threads.backgroundTasks',
    'threads.conversationOutline',
    'threads.output',
  ])
    expect(check(method, { id: 'example' })).toBeNull();
});
