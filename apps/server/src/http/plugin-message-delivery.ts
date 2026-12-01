import { createHash } from 'node:crypto';
import { appendConversationThreadEvent, type ZccDatabase } from '@zana-ai/zcc-db';

/** The event is also the receipt. Its primary key scopes retries to the plugin and destination. */
export function appendPluginMessageOnce(
  db: ZccDatabase, payload: { type: string; threadId: string; pluginId: string; text: string }, requestId: string,
  archived = false
) {
  const id = 'plugin-post-' + createHash('sha256').update(JSON.stringify([payload.pluginId, payload.threadId, requestId])).digest('hex');
  return db.transaction(() => {
    const previous = db.sqlite.prepare('SELECT payload FROM thread_events WHERE id = ?').get(id) as { payload: string } | undefined;
    if (previous) {
      if (JSON.parse(previous.payload).text !== payload.text) throw new Error('Delivery requestId already used for different text');
      return null;
    }
    if (archived) throw new Error('Posting requires an active conversation owned by the plugin');
    return appendConversationThreadEvent(db, { id, threadId: payload.threadId, type: payload.type, payload });
  });
}
