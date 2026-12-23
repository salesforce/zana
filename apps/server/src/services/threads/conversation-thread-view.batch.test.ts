import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  openDatabase, upsertHost, createEnvironment, createConversationThread, appendConversationThreadEvent,
  type ZccDatabase, type ConversationThreadRow
} from '@zana-ai/zcc-db';
import type { ProductHttpContext } from '../../http/product-context.js';
import { closeThreadReads, markThreadRead } from './thread-reads.js';
import { conversationThreadView, conversationThreadViews } from './conversation-thread-view.js';

let dataDir: string, db: ZccDatabase, ctx: ProductHttpContext;
let create: (id: string, fields?: Partial<Pick<ConversationThreadRow, 'parentThreadId' | 'originKind' | 'visibility'>>) => ConversationThreadRow;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'roster-batch-'));
  db = openDatabase(join(dataDir, 'db.sqlite'));
  ctx = { db, dataDir } as ProductHttpContext;
  const host = upsertHost(db, { name: 'fixture', hostKeyHash: 'a'.repeat(64) });
  const projectId = 'p', hostId = host.id;
  const env = createEnvironment(db, { projectId, hostId, path: dataDir, isWorktree: true, branchName: 'perf' });
  create = (id, fields) => createConversationThread(db, {
    id, projectId, hostId, environmentId: env.id, title: id, providerId: 'fake', status: 'idle', ...fields
  });
});
afterEach(() => { vi.restoreAllMocks(); closeThreadReads(dataDir); db.close(); rmSync(dataDir, { recursive: true, force: true }); });

it('keeps policy, pending flags, read markers, parent visibility and inferred launch attribution identical to detail', () => {
  const parent = create('parent');
  const hidden = create('hidden', { visibility: 'hidden' });
  const direct = create('direct', { parentThreadId: parent.id });
  const inferred = create('inferred');
  const fork = create('fork', { parentThreadId: parent.id, originKind: 'fork' });
  const privateChild = create('private-child', { parentThreadId: hidden.id });
  appendConversationThreadEvent(db, { threadId: inferred.id, type: 'client/turn/requested', payload: {
    source: 'spawn', target: { kind: 'thread-start' }, messageSource: { kind: 'thread', pluginId: 'sdk', threadId: parent.id }
  } });
  db.sqlite.prepare("INSERT INTO pending_interactions(id, thread_id, status, payload, created_at, updated_at) VALUES ('i', ?, 'pending', '{}', 1, 1)").run(direct.id);
  db.sqlite.prepare("INSERT INTO thread_permission_policy(thread_id, requested_mode, revision, status, updated_at) VALUES (?, 'full', 2, 'applying', 1)").run(direct.id);
  markThreadRead(dataDir, direct.id, 17);
  const input = [direct, inferred, fork, privateChild, hidden, parent];
  const views = conversationThreadViews(ctx, input);
  expect(views).toEqual(input.map(t => conversationThreadView(ctx, t)));
  expect(views[0]).toMatchObject({ branchName: 'perf', isWorktree: true, cwd: dataDir, lastReadSeq: 17,
    hasPendingInteraction: true, permissionPolicy: { revision: 2, requested: 'full', unconfirmed: true } });
  expect(views.map(v => v.launchParent?.id ?? null)).toEqual(['parent', 'parent', null, null, null, null]);
});

it('bounds SQL statement preparation over multiple batches, including empty rosters', () => {
  expect(conversationThreadViews(ctx, [])).toEqual([]);
  const input = db.transaction(() => Array.from({ length: 501 }, (_, i) => create('t' + i)));
  markThreadRead(dataDir, 't500', 9);
  const prepare = vi.spyOn(db.sqlite, 'prepare');
  const views = conversationThreadViews(ctx, input);
  expect(views.map(v => v.id)).toEqual(input.map(t => t.id));
  expect(views.at(-1)?.lastReadSeq).toBe(9);
  expect(prepare.mock.calls.length).toBeLessThanOrEqual(4);
});
