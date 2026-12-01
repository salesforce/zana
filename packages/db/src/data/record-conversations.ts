import type { PluginPageContext } from '@zana-ai/zcc-domain/thread-runtime';
import type { ZccDatabase } from '../connection.js';
import { archiveConversationThread } from './conversation-threads.js';

export interface RecordConversationBinding {
  key: string;
  page: PluginPageContext;
  resourceKey: string;
  firstRequestId: string;
}

/** Written inside the normal creation transaction, alongside the initial plugin metadata. */
export function bindRecordConversation(db: ZccDatabase, threadId: string, binding: RecordConversationBinding): void {
  db.sqlite.prepare('INSERT INTO record_conversations(thread_id, record_key, resource_key, page_json, first_request_id, first_dispatch_started) VALUES (?, ?, ?, ?, ?, 0)')
    .run(threadId, binding.key, binding.resourceKey, JSON.stringify(binding.page), binding.firstRequestId);
}

/** A native fork keeps the source record while leaving the original bot's default conversation in place. */
export function bindRecordFork(db: ZccDatabase, sourceId: string, targetId: string): void {
  db.sqlite.prepare(`INSERT INTO record_conversations (thread_id, record_key, resource_key, page_json, first_request_id, first_dispatch_started)
    SELECT ?, 'fork:' || ?, resource_key, page_json, 'fork:' || ?, 1 FROM record_conversations WHERE thread_id = ?`)
    .run(targetId, targetId, targetId, sourceId);
  db.sqlite.prepare(`INSERT INTO thread_plugin_metadata(thread_id, plugin_id, metadata_json)
    SELECT ?, m.plugin_id, m.metadata_json FROM thread_plugin_metadata m JOIN threads target ON target.id = ?
    WHERE m.thread_id = ? AND m.plugin_id = target.origin_plugin_id`).run(targetId, targetId, sourceId);
}

export function markRecordDispatchStarted(db: ZccDatabase, threadId: string): void {
  db.sqlite.prepare('UPDATE record_conversations SET first_dispatch_started = 1 WHERE thread_id = ?').run(threadId);
}

/** Retain the failed thread and its access boundary in History. Release its default slot for a fresh launch. */
export function abandonRecordPreparation(db: ZccDatabase, threadId: string): void {
  db.transaction(() => {
    const result = db.sqlite.prepare("UPDATE record_conversations SET record_key = 'abandoned:' || thread_id WHERE thread_id = ? AND first_dispatch_started = 0").run(threadId);
    if (result.changes) archiveConversationThread(db, threadId);
  });
}

interface RecordLookup { id: string; firstRequestId: string; started: number }

export function findRecordConversation(db: ZccDatabase, key: string): RecordLookup | undefined {
  return db.sqlite.prepare('SELECT thread_id AS id, first_request_id AS firstRequestId, first_dispatch_started AS started FROM record_conversations WHERE record_key = ?')
    .get(key) as RecordLookup | undefined;
}

export function relatedRecordConversations(db: ZccDatabase, resourceKey: string, projectIds: string[]): Array<{id: string; title: string|null; updatedAt: number; projectId: string}> {
  return db.sqlite.prepare(`SELECT t.id, t.title, t.updated_at AS updatedAt, t.project_id AS projectId FROM record_conversations r
    JOIN threads t ON t.id = r.thread_id WHERE r.resource_key = ? AND t.archived_at IS NULL AND t.visibility = 'visible' AND r.first_dispatch_started = 1
    AND t.project_id IN (SELECT value FROM json_each(?)) ORDER BY t.updated_at DESC LIMIT 50`)
    .all(resourceKey, JSON.stringify(projectIds)) as Array<{id: string; title: string|null; updatedAt: number; projectId: string}>;
}

export function recordConversationPage(db: ZccDatabase, threadId: string): PluginPageContext | undefined {
  const row = db.sqlite.prepare('SELECT page_json FROM record_conversations WHERE thread_id = ?').get(threadId) as { page_json: string } | undefined;
  return row ? JSON.parse(row.page_json) as PluginPageContext : undefined;
}
