import { scopeSql } from './memory-store.js';

export function registerProfileMemory(zcc, store, db) {
  zcc.services?.provide?.({
    async continuityNotes(ticket) {
      // No caller-supplied profile key or legacy/global tag lookups. Only the
      // built-in assistant's explicit, versioned collection can cross devices.
      const key = await zcc.services.use('bots').consumeContinuityGrant(ticket);
      if (typeof key !== 'string' || !key) throw new Error('Invalid assistant memory request.');
      return db.prepare(`SELECT id, version, deleted_at IS NOT NULL AS deleted,
        CASE WHEN deleted_at IS NULL THEN substr(name || char(10) || summary || char(10) || details,1,1200)
          ELSE '' END AS text FROM memories WHERE bot_owner_key=? ORDER BY updated_at DESC, id LIMIT 64`).all(key);
    }
  });
  zcc.rpc.method('desktop.botMemory', async input => {
    const { botId, action } = input ?? {};
    if (typeof botId !== 'string' || !botId || botId.length > 150) throw new Error('Choose an existing bot.');
    const scope = await zcc.services.use('bots').memoryScopeForBot(botId);
    if (!scope?.key || !Array.isArray(scope.chats) || !Array.isArray(scope.members)) throw new Error('Bot memory is unavailable.');
    if (action === 'list') {
      const query = input.query ?? '', offset = input.offset ?? 0;
      if (typeof query !== 'string' || query.length > 200 || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid memory search.');
      const scoped = scopeSql('all', scope.projectId);
      // Existing operator-tagged records remain read-only references. Agent-created
      // legacy records need matching immutable creation provenance as well as a tag.
      const rows = db.prepare(`SELECT m.id, m.name, m.summary, m.details, m.version,
          h.source_thread_id AS sourceThreadId, m.bot_owner_key IS NOT NULL AS editable
        FROM memories m JOIN memory_history h ON h.memory_id=m.id AND h.version=1
        WHERE m.deleted_at IS NULL AND (m.bot_owner_key=? OR (m.bot_owner_key IS NULL
          AND ${scoped.sql} AND m.created_at>=?
          AND (h.source_thread_id IS NULL OR h.source_thread_id IN (SELECT value FROM json_each(?)))
          AND EXISTS (SELECT 1 FROM json_each(m.tags_json) WHERE value=?)))
          AND (instr(lower(m.name),lower(?)) OR instr(lower(m.summary),lower(?)) OR instr(lower(m.details),lower(?)))
        ORDER BY m.updated_at DESC, m.id LIMIT 21 OFFSET ?`).all(
          scope.key, ...scoped.params, scope.createdAt, JSON.stringify(scope.members), scope.tag, query, query, query, offset);
      return { chats: scope.chats, hasMore: rows.length > 20, memories: rows.slice(0, 20).map(row => ({ ...row, editable: !!row.editable })) };
    }
    if (action === 'draft' || action === 'save') {
      const sourceThreadId = input.sourceThreadId ?? null;
      let thread;
      if (sourceThreadId !== null || action === 'draft') {
        if (!sourceThreadId || !scope.members.includes(sourceThreadId)) throw new Error('Choose a conversation belonging to this bot.');
        thread = await zcc.sdk.threads.get({ threadId: sourceThreadId });
        if (!thread || thread.originPluginId !== 'bots' || thread.deletedAt) throw new Error('This conversation is unavailable.');
      }
      if (action === 'draft') {
        if (thread.status !== 'idle') throw new Error('Choose a conversation with a completed reply.');
        const events = await zcc.sdk.threads.events.list({ threadId: sourceThreadId, order: 'desc', limit: 500,
          types: ['turn.completed', 'turn/completed', 'item/completed'] });
        const end = events.find(row => row.type === 'turn.completed' || row.type === 'turn/completed');
        const turn = end?.payload?.scope?.turnId;
        const answer = turn && end.payload.status === 'completed' && events.find(row => row.type === 'item/completed'
          && row.seq < end.seq && row.payload?.scope?.turnId === turn
          && row.payload?.item?.type === 'agentMessage' && typeof row.payload.item.text === 'string' && row.payload.item.text.trim());
        if (!answer) throw new Error('This conversation has no completed reply to remember.');
        if ((await zcc.services.use('bots').memoryScopeForBot(botId)).key !== scope.key) throw new Error('The bot changed. Reopen its profile.');
        return { details: answer.payload.item.text.trim().slice(0, 16000) };
      }
      // Re-resolve after asynchronous host calls so a deleted/recreated name cannot attach a note to the old identity.
      if ((await zcc.services.use('bots').memoryScopeForBot(botId)).key !== scope.key) throw new Error('The bot changed. Reopen its profile.');
      const memory = store.add({ scope: 'project', projectId: thread?.projectId ?? scope.projectId, botOwnerKey: scope.key, tags: [scope.tag],
        name: input.name, summary: input.summary, details: input.details, sourceThreadId, writeReason: 'Reviewed in the bot profile' });
      return { id: memory.id };
    }
    if (action !== 'update' && action !== 'forget') throw new Error('Unknown memory action.');
    if (typeof input.id !== 'string' || !Number.isSafeInteger(input.version) || input.version < 1) throw new Error('Invalid memory revision.');
    const row = db.prepare('SELECT id FROM memories WHERE id=? AND bot_owner_key=? AND deleted_at IS NULL').get(input.id, scope.key);
    if (!row) throw new Error('This memory does not belong to this bot.');
    if (action === 'forget') store.forget(row.id, input.version, 'Forgotten in the bot profile', null, scope.projectId, scope.key);
    else store.update(row.id, { expectedVersion: input.version, summary: input.summary, details: input.details,
      writeReason: 'Corrected in the bot profile' }, scope.projectId, scope.key);
    return { id: row.id };
  });
}
