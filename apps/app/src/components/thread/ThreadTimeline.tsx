import { ThreadAnnotationSelection } from './ThreadAnnotationSelection.js';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import {
  buildTimelineViewRows,
  type ThreadTimelineViewRow,
  type TimelineTitleAction,
  type TimelineTitleLink,
  type TimelineViewWorkflowWorkRow
} from '@zana-ai/zcc-thread-view';
import type { ActiveThinking, ThreadTimelineGoal } from '@zana-ai/zcc-domain/thread-runtime';
import type { TimelineRow } from '@zana-ai/zcc-server-contract';
import type { ThreadChatMessageAction } from '@zana-ai/zcc-plugin-sdk/app';
import type { PlanExecutionView } from './timeline/plan-execution-card.js';
import { showOngoingThreadWork, timelineHasRunningWork, timelineRowsAwaitUser } from './thread-timeline-model.js';
import { collectTimelineAutoExpansionRowIds } from './timeline/timeline-auto-expand.js';
import {
  findStreamingAssistantMessageId,
  streamingContentIdentity
} from './timeline/streaming-assistant.js';
import {
  clearTransientScrollbarScrolling,
  firstUnreadRowId,
  isNearBottom,
  markTransientScrollbarScrolling,
  pinScrollToBottom,
  shouldStickToBottom
} from './timeline/timeline-scroll.js';
import {
  ThreadGoalBanner,
  ThreadHostDisconnectedBanner,
  ThreadTimelineLoadError,
  ThreadWorkflowChips,
  ThreadWorkingIndicator
} from './timeline/ThreadBanners.js';
import { TimelineRows } from './timeline/TimelineRows.js';
import { retainTerminalExpansionIds } from './timeline/timeline-window.js';
import { THREAD_MESSAGE_SENT_EVENT } from './timeline/thread-optimistic-events.js';
import { observeStickyUserPrompts } from './timeline/timeline-sticky-user.js';
import { useThreadSearchHighlights } from './timeline/search-highlight.js';
import { ConversationWelcome } from '../ConversationWelcome.js';
import { PaneEmptyState } from '../PaneEmptyState.js';

export interface ThreadTimelineProps {
  botConversation?: {
    header(row: Extract<ThreadTimelineViewRow, { kind: 'conversation' }>, firstOfDay: boolean, toolbar?: React.ReactNode): React.ReactNode;
    reply(row: Extract<ThreadTimelineViewRow, { kind: 'conversation' }>): (() => void) | undefined;
    actions(row: Extract<ThreadTimelineViewRow, { kind: 'conversation' }>): React.ReactNode;
    controls: React.ReactNode;
  };
  rows: TimelineRow[];
  status: string;
  thinking: ActiveThinking | null;
  goal?: ThreadTimelineGoal | null;
  activeWorkflows?: TimelineViewWorkflowWorkRow[] | null;
  lastReadSeq?: number | null;
  onReachedBottom?: () => void;
  onCopy?: (text: string) => void;
  onTitleAction?: (action: TimelineTitleAction) => void;
  onTitleLink?: (link: TimelineTitleLink) => void;
  onOpenDiff?: (path: string) => void;
  /** Reports whether the empty-conversation welcome is showing. */
  onWelcomeChange?: (welcoming: boolean) => void;
  threadId?: string;
  originPluginId?: string;
  waitingOnUser?: boolean;
  streamingContentKey?: string;
  projectId?: string | null;
  parentThreadId?: string | null;
  onFork?: (sourceSeqEnd?: number) => void;
  forceExpandedRowIds?: ReadonlySet<string>;
  searchHitRowId?: string | null;
  /** Active find-in-thread: matches are highlighted, the current one in `searchHitRowId`. */
  search?: { query: string; occurrence: number; navigation: number };
  messageActions?: readonly ThreadChatMessageAction[];
  includePluginMessageActions?: boolean;
  planExecution?: PlanExecutionView | null;
  loadError?: string | null;
  loading?: boolean;
  archived?: boolean;
  onRetryLoad?: () => void;
  hasOlder?: boolean;
  loadingOlder?: boolean;
  onLoadOlder?: () => Promise<void>;
}

function flattenForUnread(rows: ThreadTimelineViewRow[]): Array<{ id: string; sourceSeqStart?: number }> {
  const out: Array<{ id: string; sourceSeqStart?: number }> = [];
  const visit = (list: ThreadTimelineViewRow[]) => {
    for (const row of list) {
      if (row.kind === 'turn') {
        visit(row.children ?? []);
        continue;
      }
      out.push({ id: row.id, sourceSeqStart: row.sourceSeqStart });
      if (row.kind === 'work' && row.workKind === 'delegation') visit(row.childRows);
      if (row.kind === 'bundle-summary' || row.kind === 'step-summary') visit(row.children);
    }
  };
  visit(rows);
  return out;
}

export function ThreadTimeline({
  onWelcomeChange,
  botConversation,
  rows,
  status,
  thinking,
  goal,
  activeWorkflows,
  lastReadSeq,
  onReachedBottom,
  onCopy,
  onTitleAction,
  onTitleLink,
  onOpenDiff,
  threadId,
  waitingOnUser = false,
  streamingContentKey,
  projectId,
  parentThreadId,
  originPluginId,
  onFork,
  forceExpandedRowIds,
  searchHitRowId,
  search,
  messageActions,
  includePluginMessageActions,
  planExecution,
  loading = false,
  archived = false,
  loadError = null,
  onRetryLoad,
  hasOlder = false,
  loadingOlder = false,
  onLoadOlder
}: ThreadTimelineProps) {
  const [retainedTerminalIds, setRetainedTerminalIds] = useState<string[]>([]);
  const [historyPage, setHistoryPage] = useState(0);
  const [latestPageRequest, setLatestPageRequest] = useState(0);
  const paneRef = useRef<HTMLDivElement>(null);
  const lastPinnedTopRef = useRef<number | null>(null);
  const lastPinnedHeightRef = useRef<number | null>(null);
  const lastPinnedContentHeightRef = useRef<number | null>(null);
  const scrollbarIdleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pinnedAway, setPinnedAway] = useState(false);
  const [initialOpen, setInitialOpen] = useState(true);
  const viewRows = useMemo(() => buildTimelineViewRows(rows), [rows]);
  const isBotConversation = Boolean(botConversation);
  const dayStarts = useMemo(() => {
    const starts = new Set<string>();
    if (!isBotConversation) return starts;
    let previousDay: string | undefined;
    for (const row of viewRows) {
      if (row.kind !== 'conversation' || !row.createdAt) continue;
      if (row.role === 'user' && (row.initiator !== 'user' || row.messageSource)) continue;
      const day = new Date(row.createdAt).toDateString();
      if (day !== previousDay) starts.add(row.id);
      previousDay = day;
    }
    return starts;
  }, [viewRows, isBotConversation]);
  const showLoading = loading && viewRows.length === 0 && !loadError;
  const awaitingUser = waitingOnUser || timelineRowsAwaitUser(rows);
  const showWelcome = viewRows.length === 0 && !loading && !loadError && !archived && !awaitingUser
    && (status === 'idle' || status === 'pending');
  useEffect(() => { onWelcomeChange?.(showWelcome); }, [onWelcomeChange, showWelcome]);
  useEffect(() => () => { onWelcomeChange?.(false); }, [onWelcomeChange]);
  const expansion = useMemo(
    () => collectTimelineAutoExpansionRowIds({
      rows: viewRows,
      scopeActive: showOngoingThreadWork(status, awaitingUser)
    }),
    [awaitingUser, status, viewRows]
  );
  useEffect(() => {
    setRetainedTerminalIds((current) => retainTerminalExpansionIds(current, expansion.terminalFrontierRowIds));
  }, [expansion.terminalFrontierRowIds]);
  const expansionWithRetention = useMemo(() => ({
    liveFrontierRowIds: expansion.liveFrontierRowIds,
    terminalFrontierRowIds: new Set([
      ...expansion.terminalFrontierRowIds,
      ...retainedTerminalIds
    ])
  }), [expansion.liveFrontierRowIds, expansion.terminalFrontierRowIds, retainedTerminalIds]);
  const unreadRowId = useMemo(
    () => firstUnreadRowId(flattenForUnread(viewRows), lastReadSeq),
    [lastReadSeq, viewRows]
  );
  const busy = showOngoingThreadWork(status);
  const streamingAssistantMessageId = useMemo(
    () => (busy ? findStreamingAssistantMessageId(viewRows) : null),
    [busy, viewRows]
  );
  const contentKey = streamingContentKey
    ?? streamingContentIdentity(viewRows, streamingAssistantMessageId, thinking?.updatedAt);
  const stick = !searchHitRowId && shouldStickToBottom({
    isBusy: busy,
    streaming: streamingAssistantMessageId !== null,
    userPinnedAway: pinnedAway,
    initialOpen
  });
  const pin = useCallback(() => {
    const pane = paneRef.current;
    if (!pane) return;
    pinScrollToBottom(pane);
    lastPinnedTopRef.current = pane.scrollTop;
    lastPinnedHeightRef.current = pane.clientHeight;
    lastPinnedContentHeightRef.current = pane.scrollHeight;
  }, []);

  useLayoutEffect(() => {
    setLatestPageRequest(request => request + 1);
    setInitialOpen(true);
    setPinnedAway(false);
  }, [threadId]);

  useLayoutEffect(() => {
    const pane = paneRef.current;
    if (pane) return observeStickyUserPrompts(pane);
  }, [viewRows]);

  useLayoutEffect(() => {
    const pane = paneRef.current;
    if (!pane || !stick) return;
    pin();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(pin);
    // The mobile keyboard and composer options resize the viewport, not its rows.
    observer.observe(pane);
    for (const child of pane.children) observer.observe(child);
    return () => observer.disconnect();
  }, [stick, viewRows, thinking, contentKey, pin]);

  useEffect(() => {
    if (!threadId) return;
    const onSend = (event: Event) => {
      const detail = (event as CustomEvent<{ threadId: string }>).detail;
      if (detail?.threadId !== threadId) return;
      setLatestPageRequest(request => request + 1);
      setPinnedAway(false);
      setInitialOpen(true);
      pin();
    };
    window.addEventListener(THREAD_MESSAGE_SENT_EVENT, onSend);
    return () => window.removeEventListener(THREAD_MESSAGE_SENT_EVENT, onSend);
  }, [threadId, pin]);

  const searchTarget = useMemo(
    () => search && { ...search, rowId: searchHitRowId ?? null },
    [search?.navigation, search?.occurrence, search?.query, searchHitRowId]
  );
  useThreadSearchHighlights(paneRef, searchTarget);

  // Message links flash their row; find-in-thread highlights matches instead.
  useEffect(() => {
    if (!searchHitRowId || searchTarget) return;
    const pane = paneRef.current;
    if (!pane) return;
    const el = pane.querySelector(`[data-row-id="${CSS.escape(searchHitRowId)}"]`);
    if (!(el instanceof HTMLElement)) return;
    el.classList.add('thread-timeline-search-hit');
    el.scrollIntoView({ block: 'center' });
    const timer = window.setTimeout(() => {
      el.classList.remove('thread-timeline-search-hit');
    }, 1600);
    return () => window.clearTimeout(timer);
  }, [searchHitRowId, viewRows, searchTarget]);

  useEffect(() => () => {
    clearTransientScrollbarScrolling(paneRef.current, scrollbarIdleRef);
  }, []);

  // A timeline that fits (or is already pinned) never scrolls, so opening it
  // or receiving a reply at the bottom must count as reading it.
  const latestRowId = viewRows.at(-1)?.id;
  const markVisibleBottom = useCallback(() => {
    const pane = paneRef.current;
    if (!pane || document.hidden || pane.clientHeight === 0 || !isNearBottom(pane)) return;
    onReachedBottom?.();
  }, [onReachedBottom]);
  useEffect(() => {
    if (!latestRowId) return;
    markVisibleBottom();
    document.addEventListener('visibilitychange', markVisibleBottom);
    return () => document.removeEventListener('visibilitychange', markVisibleBottom);
  }, [threadId, latestRowId, markVisibleBottom]);

  const onScroll = useCallback(() => {
    const pane = paneRef.current;
    if (!pane) return;
    markTransientScrollbarScrolling(pane, scrollbarIdleRef);
    // WebKit may adjust scroll before ResizeObserver when the keyboard resizes
    // the pane or a width change rewraps its rows. That is not scrollback.
    // Once the user has released following, resizing must preserve their place.
    if (stick && (lastPinnedHeightRef.current !== pane.clientHeight
      || lastPinnedContentHeightRef.current !== pane.scrollHeight)) {
      pin();
      return;
    }
    const near = isNearBottom(pane);
    // Android may deliver our own scroll event after new rows have increased
    // scrollHeight. The unchanged position is not a user scrollback gesture.
    if (!near && lastPinnedTopRef.current !== null
      && Math.abs(pane.scrollTop - lastPinnedTopRef.current) < 1) return;
    setPinnedAway(!near);
    if (!near) setInitialOpen(false);
    if (near) markVisibleBottom();
  }, [markVisibleBottom, pin, stick]);

  const scrollToBottom = () => {
    const pane = paneRef.current;
    if (!pane) return;
    pin();
    setLatestPageRequest(request => request + 1);
    setPinnedAway(false);
    setInitialOpen(true);
    markVisibleBottom();
  };

  const onMessageExpand = useCallback(() => {
    // Reading a prompt is scrollback: resizing it must not jump to the reply.
    setPinnedAway(true);
    setInitialOpen(false);
  }, []);

  return (
    <div className={showWelcome ? 'thread-detail-timeline-shell is-welcoming' : 'thread-detail-timeline-shell'}>
      {threadId && <ThreadAnnotationSelection rootRef={paneRef} threadId={threadId} />}
      <div className="thread-banner-stack">
        <ThreadGoalBanner goal={goal} />
        <ThreadTimelineLoadError message={loadError} onRetry={onRetryLoad} />
        <ThreadWorkflowChips workflows={activeWorkflows} />
      </div>
      <div
        className="thread-detail-timeline thread-scrollbar"
        role={botConversation ? "region" : undefined}
        aria-label={botConversation ? "Bot conversation" : undefined}
        data-testid="thread-timeline"
        aria-busy={showLoading}
        ref={paneRef}
        onScroll={onScroll}
      >
        {botConversation?.controls}
        {hasOlder && !showLoading && <button type="button" disabled={loadingOlder}
          data-testid="thread-load-older" onClick={() => {
            const pane = paneRef.current;
            const height = pane?.scrollHeight ?? 0;
            const top = pane?.scrollTop ?? 0;
            setPinnedAway(true);
            setInitialOpen(false);
            void onLoadOlder?.().then(() => {
              setHistoryPage(page => page + 1);
              requestAnimationFrame(() => {
                if (pane && pane === paneRef.current) pane.scrollTop = top + pane.scrollHeight - height;
              });
            });
          }}>{loadingOlder ? 'Loading earlier messages…' : 'Load earlier messages'}</button>}
        {showLoading ? (
          <PaneEmptyState
            art="conversation"
            title="Loading conversation…"
            hint="Bringing your thread back into view."
            testId="thread-loading"
          />
        ) : viewRows.length === 0 ? (
          showWelcome && <ConversationWelcome heading="h2" />
        ) : (
          <TimelineRows
            botPostHeader={botConversation && ((row, toolbar) => botConversation.header(row, dayStarts.has(row.id), toolbar))}
            botPostReply={botConversation?.reply}
            botPostActions={botConversation?.actions}
            rows={viewRows}
            historyPage={historyPage}
            latestPageRequest={latestPageRequest}
            targetRowId={searchHitRowId}
            expansion={expansionWithRetention}
            unreadRowId={unreadRowId}
            onCopy={onCopy}
            onMessageExpand={onMessageExpand}
            onTitleAction={onTitleAction}
            onTitleLink={onTitleLink}
            onOpenDiff={onOpenDiff}
            threadId={threadId}
            streamingAssistantMessageId={streamingAssistantMessageId}
            forceExpandedRowIds={forceExpandedRowIds}
            projectId={projectId}
            parentThreadId={parentThreadId}
            originPluginId={originPluginId}
            threadIdle={!busy && !awaitingUser}
            onFork={onFork}
            scopeActive={busy && !awaitingUser}
            messageActions={messageActions}
            includePluginMessageActions={includePluginMessageActions}
            planExecution={planExecution}
          />
        )}
        <ThreadHostDisconnectedBanner status={status} />
        {!showLoading && <ThreadWorkingIndicator
          status={status}
          thinking={thinking}
          waitingOnUser={awaitingUser}
          hasRunningWork={timelineHasRunningWork(rows)}
        />}
      </div>
      {pinnedAway ? (
        <button
          type="button"
          className="thread-scroll-bottom"
          data-testid="thread-scroll-bottom"
          aria-label="Scroll to bottom"
          onClick={scrollToBottom}
        >
          <ChevronDown size={16} />
        </button>
      ) : null}
    </div>
  );
}

export { ThreadTodoCard, ThreadPromptModeCard, ThreadWorkingIndicator } from './timeline/ThreadBanners.js';
