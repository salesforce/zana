import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveConversationMentions, searchConversationThreads, searchConversationThreadsWithHistory } from './conversation-search.js';
import type { ProductHttpContext } from '../../http/product-context.js';

const history = vi.hoisted(() => ({
  search: vi.fn(),
  lookup: vi.fn((_db: unknown, ids: string[], _projectId: string | null) =>
    ids.filter(id => id !== 'removed').map(id => ({ id, title: id, projectId: 'p1', providerId: 'codex' }))),
  hydrate: vi.fn((_ctx: unknown, threads: { id: string }[]) => threads)
}));

vi.mock('./conversation-history.js', () => ({ conversationHistoryAsync: history.search }));

vi.mock('@zana-ai/zcc-db', () => ({
  visibleConversationThreadsById: history.lookup,
  listVisibleConversationThreads: vi.fn(() => [
    { id: 'thr-alpha', projectId: 'p1', providerId: 'claude-code', title: 'Alpha review' },
    { id: 'thr-beta', projectId: 'p2', providerId: 'cursor', title: 'Beta' }
  ])
}));

vi.mock('./conversation-thread-view.js', () => ({ conversationThreadViews: history.hydrate }));

beforeEach(() => vi.clearAllMocks());

describe('searchConversationThreads', () => {
  const ctx = { db: {} } as ProductHttpContext;

  it('returns an empty list for a blank query', () => {
    expect(searchConversationThreads(ctx, '   ')).toEqual({ threads: [] });
  });

  it('does not load any metadata for misses and only enriches returned matches', async () => {
    expect(resolveConversationMentions(ctx, 'no matches')).toEqual({ threads: [] });
    expect(history.hydrate).not.toHaveBeenCalled();
    const { listVisibleConversationThreads } = await import('@zana-ai/zcc-db');
    const rows = Array.from({ length: 200 }, (_, i) => ({
      title: null, projectId: i % 2 ? 'p1' : 'p2', providerId: 'test', id: 'thread-' + i
    })) as ReturnType<typeof listVisibleConversationThreads>;
    vi.mocked(listVisibleConversationThreads).mockReturnValueOnce(rows);
    const result = resolveConversationMentions(ctx, '  THREAD- ', 'p1');
    const matches = rows.filter(row => row.projectId === 'p1').slice(0, 25);
    expect(result.threads).toEqual(matches);
    expect(history.hydrate).toHaveBeenCalledExactlyOnceWith(ctx, matches);
  });

  it('matches title, id, provider, and project', () => {
    expect(searchConversationThreads(ctx, 'alpha').threads.map((row) => row.id)).toEqual(['thr-alpha']);
    expect(searchConversationThreads(ctx, 'p2').threads.map((row) => row.id)).toEqual(['thr-beta']);
    expect(searchConversationThreads(ctx, 'cursor', 'p1').threads).toEqual([]);
  });
});

describe('saved message search', () => {
  const ctx = { db: {} } as ProductHttpContext;

  it('does not load history for a blank search', async () => {
    expect(await searchConversationThreadsWithHistory(ctx, '  ')).toEqual({ threads: [] });
    expect(history.search).not.toHaveBeenCalled();
  });

  it('preserves project scope and matching message context, excluding a concurrently removed thread', async () => {
    const matchingMessage = { text: 'Saved result', sequence: 17 };
    history.search.mockResolvedValueOnce({ rows: [
      { id: 'title-result' }, { id: 'removed' }, { id: 'message-result', matchingMessage }
    ] });
    const result = await searchConversationThreadsWithHistory(ctx, 'Saved', 'p1');
    expect(history.search).toHaveBeenCalledWith(ctx.db, { query: 'Saved', projectId: 'p1' });
    expect(history.lookup).toHaveBeenCalledExactlyOnceWith(ctx.db, ['title-result', 'removed', 'message-result'], 'p1');
    expect(result.threads.map(row => row.id)).toEqual(['title-result', 'message-result']);
    expect(result.threads[1]).toMatchObject({ matchingMessage });
    expect(result.threads[0]).not.toHaveProperty('matchingMessage');
  });

  it('does not request metadata when all results disappeared', async () => {
    history.search.mockResolvedValueOnce({ rows: [{ id: 'removed' }] });
    expect(await searchConversationThreadsWithHistory(ctx, 'gone')).toEqual({ threads: [] });
    expect(history.hydrate).not.toHaveBeenCalled();
  });

  it('bounds history hydration to 25 results when searching all projects', async () => {
    history.search.mockResolvedValueOnce({ rows: Array.from({ length: 40 }, (_, index) => ({ id: `t${index}` })) });
    const result = await searchConversationThreadsWithHistory(ctx, 'query', null);
    expect(history.search).toHaveBeenCalledWith(ctx.db, { query: 'query' });
    expect(history.lookup).toHaveBeenCalledExactlyOnceWith(ctx.db, Array.from({ length: 25 }, (_, i) => 't' + i), null);
    expect(history.hydrate).toHaveBeenCalledTimes(1);
    expect(result.threads).toHaveLength(25);
  });
});
