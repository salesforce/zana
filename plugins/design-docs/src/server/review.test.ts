import { describe, expect, it, vi } from 'vitest';
import { createRpcHandlers, UI_USER as user } from './rpc.js';
import { DesignDocStore } from './store.js';
import { createTestDatabase } from './test-db.js';
import { currentTurn } from './tools.js';
import { replacement } from '../shared/review.js';

const agent = { kind: 'agent' as const, label: 'Writer', threadId: 'thread-a' };
function setup() {
  const db = createTestDatabase();
  const store = new DesignDocStore(db);
  const { id } = store.create({ title: 'Guide', files: [{ path: 'a.md', content: 'original' }, { path: 'b.md', content: 'other' }] }, user);
  const rpc = createRpcHandlers({ store, changed: vi.fn(), sdk: {} as never });
  const version = () => store.summary(id).revision;
  const read = (path: string) => store.readFile(id, path).content;
  const action = (args: { action: string; turnKey?: string; [key: string]: unknown }) => rpc.reviewAction({
    doc: id, revision: version(), revisionIds: args.turnKey ? store.history(id).filter(entry => entry.turnKey === args.turnKey).map(entry => entry.id) : [], ...args
  });
  const write = (path: string, content: string, turn = 'turn-a') =>
    store.withTurn(turn, () => store.writeFile(id, { path, content }, agent));
  return { db, store, id, rpc, version, read, action, write };
}
describe('review operations', () => {
  it('identifies turns only from live ordered lifecycle events', async () => {
    const events = { list: vi.fn().mockResolvedValue([{ type: 'turn/started', seq: 7 }]) };
    expect(await currentTurn(events, 'a')).toBe('["a",7]');
    expect(events.list).toHaveBeenCalledWith(expect.objectContaining({ limit: 1, order: 'desc', threadId: 'a' }));
    events.list.mockResolvedValueOnce([{ type: 'turn/completed', seq: 9 }]);
    expect(await currentTurn(events, 'a')).toBeUndefined();
    events.list.mockRejectedValueOnce(Error('unavailable'));
    expect(await currentTurn(events, 'a')).toBeUndefined();
    expect(await currentTurn(undefined, 'a')).toBeUndefined();
  });

  it('restores one turn across files and leaves unrelated files and earlier turns alone', () => {
    const { store, id, read, action, write } = setup();
    write('a.md', 'earlier', 'turn-0');
    write('a.md', 'one'); write('b.md', 'two'); write('a.md', 'three'); write('new.md', 'new');
    expect(store.history(id).filter(row => row.turnKey === 'turn-a')).toHaveLength(4);
    expect(() => action({ action: 'undo', turnKey: 'turn-a', revisionIds: [store.history(id)[0].id] })).toThrow(/incomplete/);
    expect(() => action({ action: 'undo', turnKey: 'turn-a', revisionIds: ['bad'] })).toThrow(/revision IDs/);
    action({ action: 'undo', turnKey: 'turn-a' });
    expect(read('a.md')).toBe('earlier');
    expect(read('b.md')).toBe('other');
    expect(() => read('new.md')).toThrow();
    expect(() => action({ action: 'undo', turnKey: 'turn-a' })).toThrow(/incomplete/);
    expect(store.history(id)[0].turnKey).toBeUndefined();
  });

  it('rejects stale, overwritten, truncated or interleaved changes without partial writes', () => {
    const { store, id, read, action, write, version } = setup();
    write('b.md', 'edited'); write('a.md', 'another');
    const stale = version();
    store.writeFile(id, { path: 'b.md', content: 'mine' }, user);
    expect(() => action({ action: 'undo', turnKey: 'turn-a', revision: stale })).toThrow(/incomplete/);
    expect(() => action({ action: 'undo', turnKey: 'turn-a' })).toThrow(/incomplete/);
    expect(read('a.md')).toBe('another');
    write('b.md','last');
    expect(() => action({ action: 'undo', turnKey: 'turn-a' })).toThrow();
    for (let i = 0; i < 27; i++) write('a.md', String(i), 'large');
    expect(() => action({ action: 'undo', turnKey: 'large' })).toThrow();
  });

  it('reverts a rename with its comments and recreates a deleted file', () => {
    const { store, id, read, action } = setup();
    store.addComment(id, { path: 'a.md', body: 'Check' }, user);
    store.withTurn('move', () => store.renameFile(id, 'a.md', 'new.md', agent));
    action({ action: 'undo', turnKey: 'move' });
    expect(store.get(id).comments[0].path).toBe('a.md');
    store.withTurn('remove', () => store.deleteFile(id, 'b.md', agent));
    action({ action: 'undo', turnKey: 'remove' });
    expect(read('b.md')).toBe('other');
  });

  it('retains five local checkpoints, rejects stale restores and cleans up removed docs', () => {
    const { db, store, id, write, rpc, action, read, version } = setup();
    const start = version();
    for (let i = 0; i < 6; i++) action({ action: 'checkpoint', title: 'Before ' + i });
    const { checkpoints } = store.reviewInfo(id);
    expect(checkpoints).toHaveLength(5);
    expect(checkpoints[0]).toMatchObject({ title: 'Before 5', files: 2 });
    expect(rpc.reviewInfo({ doc: id })).toMatchObject({ checkpoints });
    write('a.md','changed'); write('c.md','added');
    expect(() => action({ action: 'restore', checkpoint: checkpoints[0].id, revision: start })).toThrow(/changed/);
    expect(() => action({ action: 'checkpoint', title: 'Stale', revision: start })).toThrow(/changed/);
    expect(() => action({ action: 'checkpoint', title: 'a'.repeat(81) })).toThrow();
    expect(() => action({ action: 'restore', checkpoint: -1 })).toThrow(/available/);
    action({ action: 'restore', checkpoint: checkpoints[0].id });
    expect(read('a.md')).toBe('original'); expect(read('c.md')).toBe('added');
    store.remove(id, user);
    expect(db.prepare('SELECT count(*) n FROM review_snapshots').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT count(*) n FROM review_turns').get()).toEqual({ n: 0 });
  });

  it('ties approval to displayed content, preserving it across comments only', () => {
    const { store, id, version, write } = setup();
    const revision = version();
    store.update(id, { status: 'approved', expectedRevision: revision }, user);
    store.addComment(id, { body: 'looks good' }, agent);
    expect(store.reviewInfo(id).approval).toEqual({ revision, current: true });
    write('b.md', 'new');
    expect(store.reviewInfo(id).approval?.current).toBe(false);
    expect(() => store.update(id, { status: 'approved', expectedRevision: revision }, user)).toThrow(/changed/);
    store.update(id, { status: 'review' }, user);
    expect(store.reviewInfo(id).approval).toBeNull();
  });

  it('accepts an unambiguous suggestion once, rejects others and checks file identity', () => {
    const { store, id, action, read, version } = setup();
    const input = { path: 'a.md', quote: 'original', body: 'Tighten this.\n```suggestion\nImproved\n```' };
    expect(replacement(input.body)).toBe('Improved');
    expect(replacement('not a suggestion')).toBeNull();
    expect(() => store.addComment(id, { ...input, fileId: 'other' }, user)).toThrow(/replaced/);
    const first = store.addComment(id, input, agent);
    const second = store.addComment(id, input, agent);
    const stale = version();
    action({ action: 'accept', comment: first.id });
    expect(read('a.md')).toBe('Improved');
    expect(() => action({ action: 'reject', comment: second.id, revision: stale })).toThrow(/latest/);
    expect(() => action({ action: 'accept', comment: first.id })).toThrow(/open suggestion/);
    expect(() => action({ action: 'accept', comment: second.id })).toThrow(/exactly once/);
    action({ action: 'reject', comment: second.id });
    expect(read('a.md')).toBe('Improved');
    expect(store.get(id).openComments).toBe(0);
    expect(() => action({ action: 'invalid' })).toThrow(/Unknown/);
    expect(() => action({ action: 'undo', revision: 0 })).toThrow(/required/);
  });
});
