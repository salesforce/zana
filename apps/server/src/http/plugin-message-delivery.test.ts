import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConversationThread, listConversationThreadEvents, openDatabase, upsertHost } from '@zana-ai/zcc-db';
import { expect, it } from 'vitest';
import { appendPluginMessageOnce } from './plugin-message-delivery.js';

it('replays a plugin delivery across restart and separates distinct threads, plugins and occurrences', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-post-'));
  const path = join(dir, 'db.sqlite');
  let db = openDatabase(path);
  try {
    const host = upsertHost(db, { name: 'test', hostKeyHash: 'h'.repeat(64) });
    const thread = () => createConversationThread(db, { projectId: 'p', hostId: host.id, providerId: 'codex' }).id;
    const payload = { threadId: thread(), type: 'system/plugin/message', pluginId: 'example', text: 'Ready' };
    const first = appendPluginMessageOnce(db, payload, 'occurrence-1');
    db.close();
    db = openDatabase(path);
    expect(appendPluginMessageOnce(db, payload, 'occurrence-1')).toBeNull();
    expect(appendPluginMessageOnce(db, payload, 'occurrence-1', true)).toBeNull();
    expect(() => appendPluginMessageOnce(db, payload, 'new-archived-post', true)).toThrow('active conversation');
    expect(() => appendPluginMessageOnce(db, { ...payload, text: 'Changed' }, 'occurrence-1')).toThrow('different text');
    expect(listConversationThreadEvents(db, payload.threadId)).toEqual([first]);
    expect(appendPluginMessageOnce(db, payload, 'occurrence-2')).toMatchObject({ sequence: 2 });
    expect(appendPluginMessageOnce(db, { ...payload, threadId: thread() }, 'occurrence-1')).toMatchObject({ sequence: 1 });
    expect(appendPluginMessageOnce(db, { ...payload, pluginId: 'another' }, 'occurrence-1')).toMatchObject({ sequence: 3 });
    db.sqlite.exec("CREATE TRIGGER reject_message BEFORE INSERT ON thread_events BEGIN SELECT RAISE(ABORT, 'unavailable'); END");
    expect(() => appendPluginMessageOnce(db, payload, 'occurrence-3')).toThrow('unavailable');
    db.sqlite.exec('DROP TRIGGER reject_message');
    expect(appendPluginMessageOnce(db, payload, 'occurrence-3')).toMatchObject({ sequence: 4 });
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});
