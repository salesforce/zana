import type { ThreadHistoryQuery } from '@zana-ai/zcc-domain/product';
import { PRUNE_KIND, qualifyPruningSql } from './conversation-pruning-sql.js';

export const THREAD_HISTORY_PAGE_SIZE = 40;

/** History reads are independent of the live roster, and never expose hidden runs. */
export function conversationHistoryQuery(query: ThreadHistoryQuery) {
  const offset = Number.isSafeInteger(query.offset) && query.offset! >= 0 ? Math.min(query.offset!, 100_000) : 0;
  const clauses = ["t.visibility = 'visible'"];
  const params: unknown[] = [];
  if (query.projectId) { clauses.push('t.project_id = ?'); params.push(query.projectId); }
  if (query.archived === 'archived') clauses.push('t.archived_at IS NOT NULL');
  if (query.archived === 'active') clauses.push('t.archived_at IS NULL');
  const needle = query.query?.trim().slice(0, 200);
  // Keep the snippet lookup in sequence order, but only do it for the final page.
  // The matching pass below can use separate indexes for the two event families.
  const direct = "e.type IN ('client/turn/requested', 'system/plugin/message')";
  const completed = `e.type = 'item/completed' AND ${qualifyPruningSql(PRUNE_KIND, 'e')}
    IN ('userMessage', 'assistantMessage', 'agentMessage')`;
  const pattern = needle ? `%${needle.replace(/[\\%_]/g, '\\$&')}%` : '';
  if (needle) {
    // Match the expression in the existing partial index exactly. This lets
    // SQLite discard command output and other non-message items without
    // fetching their payloads or decoding those large JSON documents.
    clauses.push(`(t.title LIKE ? ESCAPE '\\' OR EXISTS (
      SELECT 1 FROM thread_events e WHERE e.thread_id = t.id AND ${direct}
        AND e.payload LIKE ? ESCAPE '\\'
    ) OR EXISTS (
      SELECT 1 FROM thread_events e INDEXED BY thread_events_completed_identity_idx
      WHERE e.thread_id = t.id AND ${completed} AND e.payload LIKE ? ESCAPE '\\'
    ))`);
    params.push(pattern, pattern, pattern);
  }
  const rank = needle ? 'CASE WHEN instr(lower(t.title), lower(?)) > 0 THEN 0 ELSE 1 END,' : '';
  const page = `SELECT t.id, t.project_id AS projectId, t.provider_id AS providerId,
    t.title, t.updated_at AS updatedAt, t.archived_at AS archivedAt,
    t.host_id AS hostId, t.created_at AS createdAt, t.origin_plugin_id AS originPluginId,
    CASE WHEN env.id IS NULL OR env.status IN ('destroyed', 'destroying', 'failed') THEN 'The original environment is unavailable.'
      ELSE NULL END AS unavailableReason
    FROM threads t LEFT JOIN environments env ON env.id = t.environment_id
    WHERE ${clauses.join(' AND ')} ORDER BY ${rank} t.updated_at DESC, t.id DESC LIMIT ? OFFSET ?`;
  if (needle) params.push(needle);
  params.push(THREAD_HISTORY_PAGE_SIZE + 1, offset);
  if (!needle) {
    if (!query.includePreview) return { sql: page, params, offset };
    // Page before reading events. Only completed replies and display-only notices
    // belong on the rail. Never include tool arguments, user prompts or thinking.
    const sql = `WITH page AS MATERIALIZED (${page})
      SELECT page.*, (
        SELECT substr(trim(CASE WHEN e.type = 'system/plugin/message' THEN json_extract(e.payload, '$.text')
          ELSE coalesce(json_extract(e.payload, '$.event.item.text'), json_extract(e.payload, '$.item.text')) END), 1, 160)
        FROM thread_events e WHERE e.thread_id = page.id
          AND length(CAST(e.payload AS BLOB)) <= 262144 AND json_valid(e.payload)
          AND ((e.type = 'system/plugin/message' AND json_type(e.payload, '$.text') = 'text')
            OR (e.type = 'item/completed' AND coalesce(json_extract(e.payload, '$.event.item.type'),
              json_extract(e.payload, '$.item.type')) IN ('assistantMessage','agentMessage')
              AND coalesce(json_type(e.payload, '$.event.item.text'), json_type(e.payload, '$.item.text')) = 'text'
              AND coalesce(json_extract(e.payload, '$.event.item.phase'), json_extract(e.payload, '$.item.phase'), '') <> 'commentary'))
        ORDER BY e.sequence DESC LIMIT 1
      ) AS preview FROM page ORDER BY page.updatedAt DESC, page.id DESC`;
    return { sql, params, offset };
  }
  const sql = `WITH page AS MATERIALIZED (${page})
    SELECT t.*, (SELECT json_object('sequence', e.sequence, 'payload', json(e.payload))
      FROM thread_events e WHERE e.thread_id = t.id AND length(CAST(e.payload AS BLOB)) <= 262144
        AND (${direct} OR (${completed})) AND e.payload LIKE ? ESCAPE '\\'
      ORDER BY e.sequence DESC LIMIT 1) AS matchingPayload
    FROM page t ORDER BY ${rank} t.updatedAt DESC, t.id DESC`;
  return { sql, params: [...params, pattern, needle], offset };
}
