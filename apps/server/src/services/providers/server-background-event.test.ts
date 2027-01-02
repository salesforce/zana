import { settleDanglingBackgroundTasksForStoppedThread } from '../threads/conversation-background-task-reconciliation.js';
import type { ProductHub } from '../../http/product-hub.js';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, it, expect } from 'vitest';
import {
  appendConversationThreadEvent,
  createConversationThread,
  ensureServerPlacementHost,
  getConversationThreadActivityCounts,
  listConversationOpenBackgroundTaskItems,
  openDatabase,
  SERVER_PLACEMENT_HOST_ID,
  setConversationProviderThreadId,
} from '@zana-ai/zcc-db';
import {
  isBackgroundCommandTaskType,
  threadEventSchema,
  type ThreadEvent,
} from '@zana-ai/zcc-domain/thread-runtime';
import { acceptServerJobEvent, serverJobEventId } from './server-background-event.js';

let root: string;
let db: ReturnType<typeof openDatabase>;
const id = randomUUID();
const item = {
  type: 'backgroundTask',
  id: 'job:' + id,
  familyId: id,
  taskType: 'local_script',
  description: 'Read notes',
  skipTranscript: false,
};
const start = threadEventSchema.parse({
  threadId: 'a',
  providerThreadId: 'provider-a',
  type: 'item/started',
  scope: { kind: 'turn', turnId: 'turn' },
  item: { ...item, status: 'pending', taskStatus: 'running' },
});
const progress = threadEventSchema.parse({
  ...start,
  type: 'item/backgroundTask/progress',
  scope: { kind: 'thread' },
});
const end = threadEventSchema.parse({
  ...progress,
  type: 'item/backgroundTask/completed',
  item: { ...item, status: 'completed', taskStatus: 'completed' },
});
function persist(event: ThreadEvent) {
  return db.sqlite.transaction(() => {
    if (!acceptServerJobEvent(db, event)) return false;
    appendConversationThreadEvent(db, {
      id: serverJobEventId(event),
      threadId: event.threadId,
      type: event.type,
      payload: event,
    });
    return true;
  })();
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'server-thread-job-'));
  db = openDatabase(join(root, 'state.sqlite'));
  ensureServerPlacementHost(db);
  for (const name of ['a', 'b']) {
    createConversationThread(db, {
      id: name,
      hostId: SERVER_PLACEMENT_HOST_ID,
      projectId: 'p',
      environmentId: null,
      providerId: 'test',
    });
    setConversationProviderThreadId(db, name, 'provider-' + name);
  }
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

it('counts running scripts and deduplicates start, completion and stale running events after restart', () => {
  expect(isBackgroundCommandTaskType('local_script')).toBe(true);
  expect(isBackgroundCommandTaskType('unknown')).toBe(false);
  expect(persist(start)).toBe(true);
  expect(persist(progress)).toBe(false);
  settleDanglingBackgroundTasksForStoppedThread(
    {
      db,
      hub: {
        emit: () => {
          throw Error('Unexpected settlement');
        },
      } as unknown as ProductHub,
    },
    { threadId: 'a' },
  );
  expect(getConversationThreadActivityCounts(db, 'a').activeBackgroundCommandCount).toBe(1);
  expect(listConversationOpenBackgroundTaskItems(db, 'a')).toMatchObject([{ id: item.id }]);
  expect(persist(end)).toBe(true);
  db.close();
  db = openDatabase(join(root, 'state.sqlite'));
  expect(persist(end)).toBe(false);
  expect(persist(progress)).toBe(false);
  expect(persist(start)).toBe(false);
  expect(getConversationThreadActivityCounts(db, 'a').activeBackgroundCommandCount).toBe(0);
  expect(listConversationOpenBackgroundTaskItems(db, 'a')).toEqual([]);
  expect(
    db.sqlite.prepare("SELECT count(*) AS n FROM thread_events WHERE thread_id='a'").get(),
  ).toMatchObject({ n: 2 });
});
it('accepts a terminal event after a lost start and isolates threads with the same family ID', () => {
  expect(persist(end)).toBe(true);
  expect(
    persist(threadEventSchema.parse({ ...progress, threadId: 'b', providerThreadId: 'provider-b' })),
  ).toBe(true);
  expect(
    persist(
      threadEventSchema.parse({
        ...end,
        threadId: 'b',
        providerThreadId: 'provider-b',
        item: { ...item, status: 'interrupted', taskStatus: 'stopped' },
      }),
    ),
  ).toBe(true);
  expect(
    persist(
      threadEventSchema.parse({
        ...end,
        threadId: 'b',
        providerThreadId: 'provider-b',
        item: { ...item, status: 'failed', taskStatus: 'failed' },
      }),
    ),
  ).toBe(false);
  const ordinary = threadEventSchema.parse({
    ...start,
    item: { ...item, taskType: 'local_bash', status: 'pending', taskStatus: 'running' },
  });
  expect(acceptServerJobEvent(db, ordinary)).toBe(true);
  expect(serverJobEventId(ordinary)).toBeUndefined();
});
it('rejects stale bindings and malformed lifecycle flags', () => {
  for (const bad of [
    { providerThreadId: 'wrong' },
    { threadId: 'nope' },
    { item: { ...item, status: 'pending', taskStatus: 'completed' } },
    { item: { ...item, id: 'other', status: 'completed', taskStatus: 'completed' } },
    { item: { ...item, status: 'completed', taskStatus: 'completed', skipTranscript: true } },
  ]) {
    expect(() => persist(threadEventSchema.parse({ ...end, ...bad }))).toThrow();
  }
});

it('accepts a numbered progress update once and never reopens an ended job', () => {
  const notice = (n: number) =>
    threadEventSchema.parse({
      ...progress,
      item: { ...item, status: 'pending', taskStatus: 'running', summary: 'Update ' + n + ' working' },
    });
  expect(persist(start)).toBe(true);
  expect(persist(notice(1))).toBe(true);
  expect(persist(notice(1))).toBe(false);
  expect(persist(notice(2))).toBe(true);
  expect(persist(end)).toBe(true);
  expect(persist(notice(3))).toBe(false);
});
