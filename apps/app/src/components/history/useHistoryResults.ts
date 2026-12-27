import { useEffect, useState } from 'react';
import type { ConversationHistorySnapshot, ThreadHistoryPage, ThreadHistoryQuery } from '@zana-ai/zcc-domain/product';
import { product } from '../../lib/product-client.js';

export type HistoryTab = 'threads' | 'cli';
export type HistoryFilters = Pick<ThreadHistoryQuery, 'projectId' | 'archived'> & { tab: HistoryTab; query: string };
export const errorText = (error: unknown) => error instanceof Error ? error.message : 'Could not load conversation history.';

const expired = 'History expired. Refresh to try again.';

// Each keyed results pane owns one query and, on desktop, one expiring snapshot.
// A late start still owns a handle, even if the pane closed before it arrived.
export function useHistoryResults({ tab, projectId, query, archived }: HistoryFilters) {
  const [page, setPage] = useState<ThreadHistoryPage | ConversationHistorySnapshot>();
  const [error, setError] = useState('');
  const [paging, setPaging] = useState(false);
  const snapshot = page && 'snapshotId' in page ? page : undefined;

  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    let handle: string | undefined;
    const release = (id: string) => {
      // A disconnected desktop will reclaim the snapshot on expiry.
      void product.history.release(id).catch(() => {});
    };
    const fail = (reason: unknown) => { if (!disposed) setError(errorText(reason)); };
    const receive = (next: ConversationHistorySnapshot) => {
      if (disposed) {
        if (!handle && next.snapshotId) release(next.snapshotId);
        return;
      }
      handle = next.snapshotId;
      setPage(next);
      if (next.status === 'expired') setError(expired);
      else if (next.status !== 'ready') {
        timer = setTimeout(() => {
          void product.history.page(next.snapshotId).then(receive, fail);
        }, 250);
      }
    };

    if (tab === 'cli') {
      void product.history.start({ projectId, filter: projectId ? 'project' : 'all', query }).then(receive, fail);
    } else {
      void product.threads.history({ projectId, query, archived, offset: 0, includePreview: !query })
        .then(next => { if (!disposed) setPage(next); }, fail);
    }
    return () => {
      disposed = true;
      clearTimeout(timer);
      if (handle) release(handle);
    };
  }, [tab, projectId, query, archived]);

  async function loadMore() {
    if (!page || paging) return;
    setPaging(true);
    setError('');
    try {
      if ('snapshotId' in page) {
        const next = await product.history.page(page.snapshotId, page.nextPageCursor);
        if (next.status === 'expired') {
          setPage(next);
          setError(expired);
        } else {
          setPage({ ...next, rows: [...page.rows, ...next.rows] });
        }
      } else {
        const next = await product.threads.history({ projectId, query, archived, offset: page.nextOffset, includePreview: !query });
        setPage({ ...next, rows: [...page.rows, ...next.rows] });
      }
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setPaging(false);
    }
  }

  const ready = page && (!snapshot || snapshot.status === 'ready');
  return {
    rows: page?.rows ?? [], snapshot, error, paging, loadMore,
    ready, loading: !error && !ready,
    hasMore: page && ('snapshotId' in page ? ready && page.hasNextPage : page.nextOffset !== undefined)
  };
}
