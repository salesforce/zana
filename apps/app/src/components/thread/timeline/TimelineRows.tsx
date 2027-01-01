import {
  activityIntentTitleGlyph,
  buildTimelineActivityIntentTitles,
  buildTimelineRowTitle,
  findActiveLatestBundleId,
  hasTimelineExplorationIntent,
  workRowGlyph,
  type ThreadTimelineViewRow,
  type TimelineTitle,
  type TimelineViewWorkRow
} from '@zana-ai/zcc-thread-view';
import { isBackgroundAgentTaskType, isBackgroundCommandTaskType } from '@zana-ai/zcc-domain/thread-runtime';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { TIMELINE_WINDOW_SIZE, windowTimelineRows } from './timeline-window.js';
import type { ThreadChatMessageAction } from '@zana-ai/zcc-plugin-sdk/app';
import { ExpandableTimelineRow } from './ExpandableTimelineRow.js';
import { ConversationRow } from './ConversationRow.js';
import { MODERN_SQUAD_PRIVATE_NAMESPACE } from '@zana-ai/zcc-domain/squad-origin';
import { SquadNoticeRow } from './SquadNoticeRow.js';
import { SquadReportRow } from './SquadReportRow.js';
import { parseSquadReport } from './squad-report.js';
import { ThreadActivityLabel } from './ThreadActivityLabel.js';
import { TimelineTitleView } from './TimelineTitleView.js';
import { TimelineWorkGlyph } from './TimelineWorkGlyph.js';
import { TurnArchiveRow } from './TurnArchiveRow.js';
import { WorkRowBody } from './WorkRowBody.js';
import {
  collectTimelineAutoExpansionRowIds,
  isAutoExpandedRow,
  isNonExpandableSummary,
  isRowExpandable
} from './timeline-auto-expand.js';
import { pastRowDimClassName } from './timeline-title.js';
import { TimelineDetailScroll } from './TimelineDetailScroll.js';
import { isUserConversationRow, observeStickyUserPrompts, stickyTurnRanges } from './timeline-sticky-user.js';
import type { TimelineTitleActionHandler, TimelineTitleLinkHandler } from './TimelineTitleView.js';
import { visiblePlanExecution, type PlanExecutionView } from './plan-execution-card.js';
import {
  collectTimelineFilePreviewPaths,
  reuseStringListIfEqual
} from './timeline-file-preview-paths.js';

const TITLE_OPTIONS = { summaryStyle: 'bundle' as const, workStyle: 'default' as const };

function systemRowLabel(row: Extract<ThreadTimelineViewRow, { kind: 'system' }>): string {
  if (row.systemKind === 'operation' && row.operationKind === 'thread-provisioning') {
    return row.title?.trim() || 'Provisioned agent';
  }
  return row.detail ? `${row.title} — ${row.detail}` : row.title;
}

function shouldRenderCompactActivityIntentRows(
  row: ThreadTimelineViewRow
): row is Extract<TimelineViewWorkRow, { workKind: 'command' | 'tool' }> {
  return (
    row.kind === 'work'
    && (row.workKind === 'command' || row.workKind === 'tool')
    && row.approvalStatus === null
    && hasTimelineExplorationIntent(row)
  );
}

interface TimelineRowsProps {
  botPostHeader?(row: Extract<ThreadTimelineViewRow, { kind: 'conversation' }>, toolbar?: ReactNode): ReactNode;
  botPostReply?(row: Extract<ThreadTimelineViewRow, { kind: 'conversation' }>): (() => void) | undefined;
  botPostActions?(row: Extract<ThreadTimelineViewRow, { kind: 'conversation' }>): ReactNode;
  rows: ThreadTimelineViewRow[];
  now?: number;
  expansion: ReturnType<typeof collectTimelineAutoExpansionRowIds>;
  unreadRowId?: string | null;
  onCopy?: (text: string) => void;
  onMessageExpand?: () => void;
  onTitleAction?: TimelineTitleActionHandler;
  onTitleLink?: TimelineTitleLinkHandler;
  onOpenDiff?: (path: string) => void;
  threadId?: string;
  originPluginId?: string;
  compactActivityIntents?: boolean;
  nested?: boolean;
  streamingAssistantMessageId?: string | null;
  forceExpandedRowIds?: ReadonlySet<string>;
  projectId?: string | null;
  parentThreadId?: string | null;
  threadIdle?: boolean;
  onFork?: (sourceSeqEnd?: number) => void;
  /** Present-tense bundle titles are only for an active scope. */
  scopeActive?: boolean;
  messageActions?: readonly ThreadChatMessageAction[];
  includePluginMessageActions?: boolean;
  planExecution?: PlanExecutionView | null;
  filePathHints?: readonly string[];
  targetRowId?: string | null;
  historyPage?: number;
  latestPageRequest?: number;
}

// Prompt wrappers survive text deltas. Keep the observer attached until React
// actually mounts or removes a prompt, including inside expanded turn details.
function useStickyPromptRef() {
  const nodes = useRef(new Set<HTMLElement>());
  const changed = useRef(false);
  const dispose = useRef<(() => void) | undefined>(undefined);
  const register = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    const prompts = nodes.current;
    prompts.add(node);
    changed.current = true;
    return () => {
      prompts.delete(node);
      changed.current = true;
    };
  }, []);
  useLayoutEffect(() => {
    if (!changed.current) return;
    changed.current = false;
    dispose.current?.();
    const prompts = [...nodes.current];
    const pane = prompts[0]?.closest<HTMLElement>('[data-testid="thread-timeline"]');
    dispose.current = pane ? observeStickyUserPrompts(pane, prompts) : undefined;
  });
  useLayoutEffect(() => () => {
    dispose.current?.();
    dispose.current = undefined;
    changed.current = true;
  }, []);
  return register;
}

export function TimelineRows(props: TimelineRowsProps) {
  const { rows, unreadRowId, nested, scopeActive = false, planExecution } = props;
  const [pageAnchorId, setPageAnchorId] = useState<string | null>(null);
  const stickyPromptRef = useStickyPromptRef();
  const historyPageRef = useRef(props.historyPage);
  useLayoutEffect(() => { setPageAnchorId(null); }, [props.latestPageRequest]);
  useEffect(() => {
    if (historyPageRef.current === props.historyPage) return;
    historyPageRef.current = props.historyPage;
    setPageAnchorId(rows[0]?.id ?? null);
  }, [props.historyPage, rows]);
  const targetRootId = rows.find(row => row.id === props.targetRowId || props.forceExpandedRowIds?.has(row.id))?.id;
  const page = useMemo(() => windowTimelineRows(rows, TIMELINE_WINDOW_SIZE, {
    startId: pageAnchorId, keepId: targetRootId, isContextRow: nested ? undefined : isUserConversationRow
  }), [rows, pageAnchorId, targetRootId, nested]);
  const visibleRows = page.visible;
  const filePathHintsRef = useRef<readonly string[]>([]);
  const collectedPaths = useMemo(() => props.filePathHints ?? collectTimelineFilePreviewPaths(rows), [props.filePathHints, rows]);
  const filePathHints = reuseStringListIfEqual(
    filePathHintsRef.current,
    collectedPaths
  );
  filePathHintsRef.current = filePathHints;
  const rowProps = { ...props, filePathHints };
  const activeLatestBundleId = useMemo(() => findActiveLatestBundleId(rows), [rows]);
  const turns = useMemo(() => stickyTurnRanges(visibleRows), [visibleRows]);
  const titles = useMemo(() => new Map(visibleRows.map(row => [row.id, buildTimelineRowTitle(row, {
    ...TITLE_OPTIONS,
    isActiveLatestBundle: scopeActive && row.kind === 'bundle-summary' && row.id === activeLatestBundleId
  })])), [visibleRows, scopeActive, activeLatestBundleId]);
  const latestUserRowId = useMemo(() => {
    if (nested) return null;
    const allTurns = stickyTurnRanges(rows);
    return allTurns.length > 0 ? rows[allTurns[allTurns.length - 1]!.start]?.id : null;
  }, [nested, rows]);
  const latestPlan = visiblePlanExecution(planExecution);
  const renderItems = (slice: readonly ThreadTimelineViewRow[]) =>
    slice.map((row) => {
      const title = titles.get(row.id)!;
      const squadRow = renderSquadRow(row, props.projectId);
      return (
        <div
          key={row.id}
          ref={isUserConversationRow(row) && !squadRow && !props.botPostHeader ? stickyPromptRef : undefined}
          className={`thread-timeline-item${row.kind === 'conversation' && !squadRow ? ` is-${row.role}` : ''}`}
        >
          {unreadRowId === row.id ? (
            <div className="thread-unread-divider" data-testid="thread-unread-divider">
              New
            </div>
          ) : null}
          {squadRow ?? <TimelineRowView
            {...rowProps}
            {...(props.botPostActions && row.id.startsWith('bot-post/') && {onFork: undefined, threadId: undefined, includePluginMessageActions: false})}
            row={row}
            title={title}
            activeLatestBundleId={activeLatestBundleId}
            planExecution={row.id === latestUserRowId ? latestPlan : null}
          />}
        </div>
      );
    });
  const list = (() => {
    if (turns.length === 0) return renderItems(visibleRows);
    const prefix = turns[0]!.start > 0 ? renderItems(visibleRows.slice(0, turns[0]!.start)) : null;
    return (
      <>
        {prefix}
        {turns.map((turn) => (
          <div key={`sticky-turn:${visibleRows[turn.start]!.id}`} className="thread-timeline-current-turn">
            {renderItems(visibleRows.slice(turn.start, turn.end))}
          </div>
        ))}
      </>
    );
  })();
  const boundedList = <>
    {page.hiddenCount > 0 && <button type="button" data-testid="timeline-earlier-page" onClick={() => {
      setPageAnchorId(rows[Math.max(0, page.hiddenCount - TIMELINE_WINDOW_SIZE)]!.id);
    }}>{nested ? 'Earlier details' : 'Earlier messages'}</button>}
    {list}
    {page.hiddenAfterCount > 0 && <button type="button" data-testid="timeline-later-page" onClick={() => {
      const start = rows.length - page.hiddenAfterCount;
      setPageAnchorId(start >= rows.length - TIMELINE_WINDOW_SIZE ? null : rows[start]!.id);
    }}>{nested ? 'Later details' : 'Later messages'}</button>}
  </>;
  if (nested) {
    return <div className="thread-timeline-nested">{boundedList}</div>;
  }
  return <div className="thread-timeline-window">{boundedList}</div>;
}

function renderSquadRow(row: ThreadTimelineViewRow, projectId?: string | null) {
  if (row.kind !== 'conversation' || row.role !== 'user' || row.senderThreadId
    || row.references?.length || row.mentions?.length || row.turnRequest.status === 'rejected'
    || row.turnRequest.status === 'cancelled') return null;
  // The event projection supplies zero counts and empty arrays even for plain text.
  const files = row.attachments;
  if (files && (files.webImages || files.localImages || files.localFiles
    || files.imageUrls?.length || files.localImagePaths?.length || files.localFilePaths?.length)) return null;
  const source = row.messageSource;
  if (source) {
    return source.pluginId === MODERN_SQUAD_PRIVATE_NAMESPACE && source.kind === 'job' && source.squadNotice
      ? <SquadNoticeRow id={row.id} notice={source.squadNotice} original={row.text} /> : null;
  }
  const report = parseSquadReport(row.text);
  return report ? <SquadReportRow id={row.id} projectId={projectId} report={report} original={row.text} /> : null;
}

function TimelineRowView({
  botPostActions,
  botPostHeader,
  botPostReply,
  row,
  title,
  now,
  expansion,
  unreadRowId,
  onCopy,
  onMessageExpand,
  onTitleAction,
  onTitleLink,
  onOpenDiff,
  threadId,
  compactActivityIntents = false,
  activeLatestBundleId,
  streamingAssistantMessageId,
  forceExpandedRowIds,
  projectId,
  parentThreadId,
  originPluginId,
  threadIdle,
  onFork,
  messageActions,
  includePluginMessageActions,
  planExecution,
  filePathHints,
  targetRowId
}: TimelineRowsProps & {
  row: ThreadTimelineViewRow;
  title: TimelineTitle;
  activeLatestBundleId: string | null;
}) {
  const autoOpen = isAutoExpandedRow(row.id, expansion);
  const dim = pastRowDimClassName({ row, activeLatestBundleId, autoOpen });
  const summary = (
    <TimelineTitleView
      title={title}
      now={now}
      live={threadIdle !== true}
      onAction={onTitleAction}
      onLink={onTitleLink}
    />
  );
  const nestedProps = {
    now,
    expansion,
    unreadRowId,
    onCopy,
    onMessageExpand,
    onTitleAction,
    onTitleLink,
    onOpenDiff,
    threadId,
    compactActivityIntents: true,
    streamingAssistantMessageId,
    forceExpandedRowIds,
    projectId,
    parentThreadId,
    originPluginId,
    threadIdle,
    onFork,
    messageActions,
    includePluginMessageActions,
    filePathHints,
    targetRowId
  };

  if (row.kind === 'conversation') {
    const streaming = row.role === 'assistant' && row.id === streamingAssistantMessageId;
    return (
      <ConversationRow
        postHeader={botPostHeader && (toolbar => botPostHeader(row, toolbar))}
        onPostReply={streaming ? undefined : botPostReply?.(row)}
        replies={botPostActions?.(row)}
        row={row}
        onCopy={onCopy}
        onMessageExpand={onMessageExpand}
        forceExpanded={forceExpandedRowIds?.has(row.id) === true}
        threadId={threadId}
        projectId={projectId}
        parentThreadId={parentThreadId}
        originPluginId={originPluginId}
        threadIdle={threadIdle}
        streaming={streaming}
        onFork={onFork}
        messageActions={messageActions}
        includePluginMessageActions={includePluginMessageActions}
        planExecution={planExecution}
        filePathHints={filePathHints}
      />
    );
  }

  if (row.kind === 'system') {
    const label = systemRowLabel(row);
    const isRunning = row.systemKind === 'operation' && row.status === 'pending';
    const isError = row.systemKind === 'error' || row.systemKind === 'reconnect';
    if (isError && row.detail) {
      return (
        <ExpandableTimelineRow
          dim={dim}
          testId="thread-system-row"
          status={row.status ?? undefined}
          rowId={row.id}
          expandable
          autoExpanded={row.systemKind === 'reconnect'}
          forceExpanded={forceExpandedRowIds?.has(row.id) === true}
          summary={
            <span className="thread-timeline-system-title" data-thread-search-content="">{row.title}</span>
          }
        >
          <pre className="thread-timeline-system-detail" data-thread-search-content="">{row.detail}</pre>
        </ExpandableTimelineRow>
      );
    }
    return (
      <p
        className={`thread-timeline-system${isRunning ? ' thread-working-indicator' : dim ? ' is-dim' : ''}`}
        data-testid="thread-system-row"
        data-row-id={row.id}
        data-status={row.status ?? undefined}
        data-thread-search-content=""
      >
        {isRunning ? <ThreadActivityLabel label={label} /> : label}
      </p>
    );
  }

  if (row.kind === 'turn') {
    return (
      <TurnArchiveRow
        row={row}
        title={title}
        now={now}
        dim={Boolean(dim)}
        expansion={expansion}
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
        threadIdle={threadIdle}
        onFork={onFork}
        messageActions={messageActions}
        includePluginMessageActions={includePluginMessageActions}
        filePathHints={filePathHints}
        targetRowId={targetRowId}
      />
    );
  }

  if (compactActivityIntents && shouldRenderCompactActivityIntentRows(row)) {
    const titles = buildTimelineActivityIntentTitles(row);
    if (titles.length > 0) {
      return (
        <>
          {titles.map((entry) => (
            <article
              key={entry.id}
              className={`thread-timeline-work is-compact${dim ? ' is-dim' : ''}`}
              data-testid="thread-work-row"
              data-row-id={entry.id}
            >
              <div className="thread-timeline-work-header">
                <TimelineWorkGlyph name={activityIntentTitleGlyph(entry)} />
                <TimelineTitleView title={entry.title} now={now} live={threadIdle !== true} onAction={onTitleAction} onLink={onTitleLink} />
              </div>
            </article>
          ))}
        </>
      );
    }
  }

  const nestedList = row.kind === 'work' && row.workKind === 'delegation'
    ? <TimelineRows rows={row.childRows} nested {...nestedProps} scopeActive={row.status === 'pending'} />
    : row.kind === 'bundle-summary' || row.kind === 'step-summary'
      ? <TimelineRows rows={row.children} nested {...nestedProps} scopeActive={false} />
      : null;
  const nestedStreaming = expansion.liveFrontierRowIds.has(row.id);
  const nested = capNestedList(row, nestedList, nestedStreaming);

  const body = row.kind === 'work'
    ? (
      <WorkRowBody
        row={row}
        threadId={threadId}
        onOpenDiff={onOpenDiff}
      />
    )
    : null;

  const expandable = isRowExpandable(row);
  const hasBody = Boolean(body) || Boolean(nested);
  const glyph = row.kind === 'work' ? workRowGlyph(row) : null;
  const backgroundTask =
    row.kind === 'work'
    && row.workKind === 'workflow'
    && (isBackgroundCommandTaskType(row.taskType) || isBackgroundAgentTaskType(row.taskType));

  return (
    <ExpandableTimelineRow
      testId={backgroundTask ? 'thread-background-task-row' : 'thread-work-row'}
      rowId={row.id}
      status={'status' in row ? row.status : undefined}
      dim={dim}
      autoExpanded={autoOpen}
      terminalAutoExpanded={expansion.terminalFrontierRowIds.has(row.id)}
      forceExpanded={forceExpandedRowIds?.has(row.id) === true}
      expandable={expandable && hasBody}
      summary={summary}
      glyph={glyph}
    >
      {body}
      {nested}
    </ExpandableTimelineRow>
  );
}

function capNestedList(
  row: ThreadTimelineViewRow,
  nestedList: ReactNode,
  streaming: boolean
): ReactNode {
  if (nestedList == null) return null;
  if (row.kind === 'work' && row.workKind === 'delegation') {
    return (
      <TimelineDetailScroll
        size="delegation"
        streaming={streaming}
        contentKey={`${row.id}:${row.childRows.length}`}
      >
        {nestedList}
      </TimelineDetailScroll>
    );
  }
  if (
    (row.kind === 'bundle-summary' || row.kind === 'step-summary')
    && isNonExpandableSummary(row.children)
  ) {
    return (
      <TimelineDetailScroll
        size="summary"
        streaming={streaming}
        contentKey={`${row.id}:${row.children.length}`}
      >
        {nestedList}
      </TimelineDetailScroll>
    );
  }
  return nestedList;
}
