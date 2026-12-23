import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createConversationThread, createEnvironment, openDatabase, upsertHost } from '../index.js';
import {
  getConversationThreadActivityCounts,
  listConversationOpenBackgroundTaskEvents,
  listConversationOpenBackgroundTaskItems
} from './conversation-activity.js';

it('upgrades old histories, isolates task items and seeks the partial index for all three reads', () => {
  const dir = mkdtempSync(join(tmpdir(), 'zcc-history-index-'));
  const file = join(dir, 'runtime.sqlite');
  let db = openDatabase(file);
  try {
    db.sqlite.exec(`
      DROP INDEX thread_events_background_tasks_idx;
      DROP TRIGGER thread_revision_created;
      DROP TRIGGER thread_revision_inserted;
      DROP TRIGGER thread_revision_deleted;
      DROP TRIGGER thread_revision_updated;
      ALTER TABLE threads DROP COLUMN event_revision;
      DELETE FROM runtime_schema_migrations WHERE version >= 44;
    `);
    const host = upsertHost(db, { name: 'test', hostKeyHash: 'h'.repeat(64) });
    const env = createEnvironment(db, { projectId: 'project', hostId: host.id, path: dir });
    const { id } = createConversationThread(db, {
      projectId: 'project', hostId: host.id, environmentId: env.id, providerId: 'fake'
    });
    const add = db.sqlite.prepare(`INSERT INTO thread_events(id,thread_id,sequence,type,payload,created_at)
      VALUES (?, ?, ?, 'item/started', ?, ?)`);
    const event = (name: string, kind: string) => ({
      threadId: id, type: 'item/started', scope: { kind: 'thread' },
      item: { type: kind, id: name, taskType: 'local_bash', status: 'pending' }
    });
    const direct = event('direct', 'backgroundTask');
    const nested = event('wrapped', 'delegation');
    const command = event('unrelated', 'commandExecution');
    add.run('a', id, 1, JSON.stringify({ ...direct, event: command }), 1);
    add.run('b', id, 2, JSON.stringify({ event: nested }), 2);
    // Prefer the direct envelope. Never treat a nested task as the direct command.
    add.run('c', id, 3, JSON.stringify({ ...command, event: event('extra', 'delegation') }), 3);
    add.run('d', id, 4, '{malformed', 4);
    add.run('e', id, 5, JSON.stringify({ item: direct.item }), 5);
    db.close();
    db = openDatabase(file);
    const spy = vi.spyOn(db.sqlite, 'prepare');
    expect(listConversationOpenBackgroundTaskEvents(db, id).map(row => row.id)).toEqual(['a', 'b']);
    expect(listConversationOpenBackgroundTaskItems(db, id)).toEqual([nested.item, direct.item]);
    expect(getConversationThreadActivityCounts(db, id)).toMatchObject({
      activeBackgroundCommandCount: 1, activeBackgroundAgentCount: 1
    });
    const sql = spy.mock.calls.map(([statement]) => statement).filter(statement => statement.includes('visible_tasks AS'));
    spy.mockRestore();
    expect(sql).toHaveLength(3);
    for (const statement of sql) {
      const plan = db.sqlite.prepare('EXPLAIN QUERY PLAN ' + statement)
        .all(...Array(statement.match(/\?/g)!.length).fill(1));
      expect(JSON.stringify(plan)).toContain('SEARCH thread_events USING INDEX thread_events_background_tasks_idx');
    }
    // The index follows edits that move an item out of and back into its predicate.
    db.sqlite.prepare("UPDATE thread_events SET payload=? WHERE id='a'").run(JSON.stringify(command));
    expect(listConversationOpenBackgroundTaskEvents(db, id).map(row => row.id)).toEqual(['b']);
    db.sqlite.prepare("UPDATE thread_events SET payload=? WHERE id='c'").run(JSON.stringify(direct));
    db.close();
    db = openDatabase(file);
    expect(listConversationOpenBackgroundTaskEvents(db, id).map(row => row.id)).toEqual(['b', 'c']);
    expect(db.sqlite.prepare("SELECT payload FROM thread_events WHERE id='d'").get()).toEqual({ payload: '{malformed' });
  } finally {
    vi.restoreAllMocks();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('prepares badge reads once per connection and still observes new events and other threads', () => {
  const dir = mkdtempSync(join(tmpdir(), 'zcc-badge-statements-'));
  const a = openDatabase(join(dir, 'one.sqlite'));
  const b = openDatabase(join(dir, 'two.sqlite'));
  try {
    const host = upsertHost(a, { name: 'test', hostKeyHash: 'h'.repeat(64) });
    const env = createEnvironment(a, { projectId: 'project', hostId: host.id, path: dir });
    const { id } = createConversationThread(a, {
      projectId: 'project', hostId: host.id, environmentId: env.id, providerId: 'fake'
    });
    const add = a.sqlite.prepare('INSERT INTO thread_events(id,thread_id,sequence,type,payload,created_at) VALUES (?, ?, ?, ?, ?, ?)');
    const first = vi.spyOn(a.sqlite, 'prepare');
    const other = vi.spyOn(b.sqlite, 'prepare');
    expect(getConversationThreadActivityCounts(a, id).activeGoalCount).toBe(0);
    add.run('goal', id, 1, 'thread/goal/updated', JSON.stringify({ threadId: id, scope: { kind: 'thread' }, type: 'thread/goal/updated' }), 1);
    expect(getConversationThreadActivityCounts(a, id).activeGoalCount).toBe(1);
    expect(getConversationThreadActivityCounts(b, id).activeGoalCount).toBe(0);
    for (let i = 0; i < 300; i++) {
      expect(getConversationThreadActivityCounts(a, 'inactive-' + i).activeGoalCount).toBe(0);
    }
    add.run('clear', id, 2, 'thread/goal/cleared', JSON.stringify({ threadId: id, scope: { kind: 'thread' }, type: 'thread/goal/cleared' }), 2);
    expect(getConversationThreadActivityCounts(a, id).activeGoalCount).toBe(0);
    expect(first).toHaveBeenCalledTimes(2);
    expect(other).toHaveBeenCalledTimes(2);
  } finally {
    vi.restoreAllMocks();
    a.close();
    b.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
