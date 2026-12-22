import { subscribeProductReconnect } from '../../../lib/product-ws.js';
import { useEffect, useState } from 'react';
import { createCoalescedRunner } from '../../../lib/coalesced-runner.js';
import { createThreadRefreshScheduler } from '../../../views/threads/thread-detail-refresh.js';
import type { PendingInteraction } from '@zana-ai/zcc-domain/thread-runtime';
import { product } from '../../../lib/product-client.js';

export function isOpenThreadUpdate(payload: unknown, threadId: string): payload is { id: string; hasPendingInteraction?: unknown } {
  return Boolean(
    payload
    && typeof payload === 'object'
    && 'id' in payload
    && (payload as { id: string }).id === threadId
  );
}

export function isOpenThreadEvent(payload: unknown, threadId: string): boolean {
  return Boolean(
    payload
    && typeof payload === 'object'
    && 'threadId' in payload
    && (payload as { threadId: string }).threadId === threadId
  );
}

const EMPTY: PendingInteraction[] = [];

// A mounted child banner and its open thread can show the same approval.
// Keep one subscription and at most one request plus one follow-up per thread.
function watchInteractions(threadId: string) {
  let items: PendingInteraction[] | undefined;
  let active: AbortController | undefined;
  const listeners = new Set<(items: PendingInteraction[]) => void>();
  const runner = createCoalescedRunner(async () => {
    const request = new AbortController();
    active = request;
    const timeout = setTimeout(() => request.abort(), 10_000);
    try {
      // A failed or cancelled read leaves the last known approvals in place.
      const next = await product.threads.interactions.list(threadId, { signal: request.signal });
      if (request.signal.aborted || !Array.isArray(next) || (!next.length && items?.length === 0)) return;
      items = next;
      for (const listener of listeners) listener(items);
    } finally {
      clearTimeout(timeout);
      active = undefined;
    }
  });
  const refresh = createThreadRefreshScheduler(runner.run);
  const stopReconnect = subscribeProductReconnect(() => {
    active?.abort();
    runner.run();
  });
  const stopUpdated = product.threads.onUpdated((payload) => {
    if (!isOpenThreadUpdate(payload, threadId)) return;
    // The server emits an updated thread when an approval opens or closes.
    // Prioritize both transitions, even during continuous output.
    if (typeof payload.hasPendingInteraction === 'boolean' && payload.hasPendingInteraction !== Boolean(items?.length)) runner.run();
    else refresh.schedule();
  });
  const stopEvents = product.threads.onEvent((payload) => {
    if (isOpenThreadEvent(payload, threadId)) refresh.schedule();
  });
  runner.run();
  return {
    subscribe(listener: (items: PendingInteraction[]) => void) {
      listeners.add(listener);
      if (items) listener(items);
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        active?.abort();
        watchers.delete(threadId);
        runner.dispose();
        refresh.dispose();
        stopUpdated();
        stopEvents();
        stopReconnect();
      };
    }
  };
}

const watchers = new Map<string, ReturnType<typeof watchInteractions>>();

export function useOpenPendingInteractions(threadId: string | null, enabled = true): PendingInteraction[] {
  const [snapshot, setSnapshot] = useState<{ threadId: string; items: PendingInteraction[] }>();
  useEffect(() => {
    if (!threadId || !enabled) return;
    let watcher = watchers.get(threadId);
    if (!watcher) {
      watcher = watchInteractions(threadId);
      watchers.set(threadId, watcher);
    }
    return watcher.subscribe(items => setSnapshot({ threadId, items }));
  }, [threadId, enabled]);
  return snapshot && snapshot.threadId === threadId ? snapshot.items : EMPTY;
}
