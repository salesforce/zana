import { createHash } from 'node:crypto';
import { z } from 'zod';
import { getConversationThread, SERVER_PLACEMENT_HOST_ID, type ZccDatabase } from '@zana-ai/zcc-db';
import { LOCAL_SCRIPT_TASK_TYPE, type ThreadEvent } from '@zana-ai/zcc-domain/thread-runtime';

// A worker restart changes the assembler's random item IDs. A script job has one stable
// family ID for its entire lifetime, and only two durable edges: running and terminal.
function edge(event: ThreadEvent) {
  if (
    (event.type !== 'item/started' &&
      event.type !== 'item/backgroundTask/progress' &&
      event.type !== 'item/backgroundTask/completed') ||
    event.item.type !== 'backgroundTask' ||
    event.item.taskType !== LOCAL_SCRIPT_TASK_TYPE
  )
    return;
  const family = z.uuid().parse(event.item.familyId);
  const terminal = event.type === 'item/backgroundTask/completed';
  const { status, taskStatus } = event.item;
  const valid = terminal
    ? (taskStatus === 'completed' && status === 'completed') ||
      (taskStatus === 'failed' && status === 'failed') ||
      (taskStatus === 'stopped' && status === 'interrupted')
    : taskStatus === 'running' && status === 'pending';
  if (!valid || !event.providerThreadId || event.item.id !== `job:${family}` || event.item.skipTranscript)
    throw new Error('Invalid script lifecycle event');
  const key = createHash('sha256')
    .update(JSON.stringify([event.threadId, event.providerThreadId, family]))
    .digest('hex');
  const update =
    !terminal && event.type === 'item/backgroundTask/progress'
      ? /^Update (\d{1,2}) /.exec(event.item.summary ?? '')?.[1]
      : undefined;
  return { key, terminal, update, providerThreadId: event.providerThreadId };
}

export function serverJobEventId(event: ThreadEvent): string | undefined {
  const job = edge(event);
  if (job)
    return `script:${job.key}:${job.terminal ? 'end' : job.update ? 'update:' + job.update : 'start'}`;
}

/** Check and append with serverJobEventId in the same SQLite transaction. */
export function acceptServerJobEvent(db: ZccDatabase, event: ThreadEvent): boolean {
  const job = edge(event);
  if (!job) return true;
  const thread = getConversationThread(db, event.threadId);
  if (
    !thread ||
    thread.hostId !== SERVER_PLACEMENT_HOST_ID ||
    thread.environmentId !== null ||
    thread.providerThreadId !== job.providerThreadId ||
    thread.archivedAt !== null
  )
    throw new Error('Stale script lifecycle event');
  const end = `script:${job.key}:end`;
  const start = serverJobEventId(event)!;
  return !db.sqlite
    .prepare('SELECT 1 FROM thread_events WHERE thread_id = ? AND id IN (?, ?) LIMIT 1')
    .get(event.threadId, end, job.terminal ? end : start);
}
