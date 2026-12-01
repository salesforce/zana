import { useNavigate } from 'react-router-dom';
import type { MouseEvent } from 'react';
import type { ThreadListItem } from '../thread-store.js';
import { getThreadRoutePath } from '../lib/route-paths.js';
import { showOngoingThreadWork, threadStatusLabel, threadStatusTone } from './thread/thread-timeline-model.js';
import { useThreadWorkingPhrase } from './thread/useThreadWorkingPhrase.js';
import { ProviderIcon } from './thread/pickers/ProviderIcon.js';
import { FleetKindChip } from './FleetKindChip.js';
import { isModernSquadThread, modernSquadDescription, withModernSquadLabel } from '../lib/squad-transport.js';
import {
  getThreadListIndicatorLabel,
  resolveThreadListIndicator,
  threadListIndicatorState
} from './thread-list-indicator.js';
import { useThreadRowSplitDrag } from './sidebar/useThreadRowSplitDrag.js';
import { ThreadProcessBadge } from './ThreadProcessBadge.js';
import { usePaneContentSplitIndicator } from './sidebar/paneContentSplitIndicator.js';
import { SplitPaneMiniMap } from './sidebar/SplitPaneMiniMap.js';

export function ThreadListEntry({
  thread,
  projectName,
  projectId,
  active = false,
  onContextMenu
}: {
  thread: ThreadListItem;
  projectName?: string;
  projectId?: string | null;
  active?: boolean;
  onContextMenu?: (e: MouseEvent) => void;
}) {
  const navigate = useNavigate();
  const modernSquad = isModernSquadThread(thread);
  const displayStatus = thread.runtime?.displayStatus ?? thread.status;
  const waitingOnUser = thread.hasPendingPeerReview || (displayStatus !== 'error' && Boolean(thread.hasPendingInteraction));
  const working = showOngoingThreadWork(displayStatus, waitingOnUser);
  const workingPhrase = useThreadWorkingPhrase(working);
  const tone = thread.hasPendingPeerReview ? 'blocked' : threadStatusTone(displayStatus, waitingOnUser);
  const statusLabel = threadStatusLabel(displayStatus, waitingOnUser, null, workingPhrase);
  const routeProjectId = projectId ?? null;
  const listIndicator = resolveThreadListIndicator(threadListIndicatorState(thread));
  const listIndicatorLabel = getThreadListIndicatorLabel(listIndicator);
  const { onPointerDown, openInSplit, consumeClick } = useThreadRowSplitDrag({
    projectId: routeProjectId,
    threadId: thread.id,
    title: thread.title ?? 'Untitled agent'
  });
  const splitIndicator = usePaneContentSplitIndicator({
    kind: 'thread',
    projectId: routeProjectId,
    threadId: thread.id
  });
  return (
    <button
      type="button"
      className={`agents-row is-thread ${active ? 'active' : ''}${modernSquad ? ' is-modern' : ''}`}
      data-testid="thread-list-entry"
      data-kind="thread"
      data-squad-transport={modernSquad ? 'MODERN' : undefined}
      data-status={thread.status}
      onPointerDown={onPointerDown}
      onClick={(e) => {
        if (consumeClick()) return;
        if (e.metaKey || e.ctrlKey) {
          e.preventDefault();
          openInSplit();
          return;
        }
        navigate(getThreadRoutePath(thread.id, projectId));
      }}
      onContextMenu={onContextMenu}
      aria-current={active ? 'true' : undefined}
      aria-description={modernSquadDescription(modernSquad)}
      title={withModernSquadLabel(`${thread.title ?? 'Untitled agent'}${projectName ? ` — ${projectName}` : ''} · ${thread.status}`, modernSquad)}
    >
      <span className="agents-row-icon">
        <ProviderIcon providerId={thread.providerId} size={13} />
      </span>
      <span className="agents-row-text">
        <span className="agents-row-title-line">
          <span className={`tab-agent-dot agent-${tone}`} aria-hidden="true" />
          <span className="agents-row-title">{thread.title ?? 'Untitled agent'}</span>
          <FleetKindChip kind="thread" />
          <ThreadProcessBadge thread={thread} />
          {listIndicator !== 'none' && listIndicator !== 'background-command' ? (
            <span
              className={`thread-list-indicator is-${listIndicator}`}
              data-testid="thread-list-indicator"
              data-kind={listIndicator}
              title={listIndicatorLabel ?? undefined}
              aria-label={listIndicatorLabel ?? undefined}
            />
          ) : null}
          {splitIndicator.miniMap ? (
            <SplitPaneMiniMap slots={splitIndicator.miniMap} label="Split position" isWorking={working} />
          ) : null}
        </span>
        <span className="agents-row-meta">
          {projectName && <span className="agents-row-project">{projectName}</span>}
          {waitingOnUser ? (
            <span className="agents-row-needs-you">Needs you</span>
          ) : working ? (
            <span className="thread-list-entry-working is-shimmer" data-testid="thread-list-entry-working">
              {workingPhrase}
            </span>
          ) : (
            <span className={thread.status === 'error' ? 'agents-row-needs-you' : 'agents-row-duration'}>
              {statusLabel || thread.status}
            </span>
          )}
        </span>
      </span>
    </button>
  );
}
