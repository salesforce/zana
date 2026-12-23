import {
  applyTimelineDelta,
  retainLatestTimelineWindow,
  type TimelineDelta,
  type TimelineRow
} from '@zana-ai/zcc-server-contract';

export const THREAD_DETAIL_LOAD_ERROR = 'Could not load the conversation.';

/** Apply each response as it arrives; a slow metadata lookup must not hold up the conversation. */
export async function loadThreadDetailProgressively<Detail, Timeline>(
  detailRequest: Promise<Detail>,
  timelineRequest: Promise<Timeline>,
  callbacks: {
    onDetail: (detail: Detail, timeline: Timeline | null) => void;
    onTimeline: (timeline: Timeline, detail: Detail | null) => void;
    onTimelineError: (error: unknown) => void;
  }
) {
  let detail: Detail | null = null;
  let timeline: Timeline | null = null;
  return Promise.allSettled([
    detailRequest.then((value) => {
      detail = value;
      callbacks.onDetail(value, timeline);
      return value;
    }),
    timelineRequest.then((value) => {
      timeline = value;
      callbacks.onTimeline(value, detail);
      return value;
    }, (error: unknown) => {
      callbacks.onTimelineError(error);
      throw error;
    })
  ]);
}

export function threadDetailLoadError(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return THREAD_DETAIL_LOAD_ERROR;
}

export function resolveThreadDetailStatus(
  thread: { runtime?: { displayStatus?: string }; status?: string } | null | undefined,
  timelineStatus?: string
): string {
  return thread?.runtime?.displayStatus || thread?.status || timelineStatus || '';
}

export function resolveTimelinePollRows(args: {
  prevRows: readonly TimelineRow[];
  prevMaxSeq: number;
  useDelta: boolean;
  timeline: {
    delta?: TimelineDelta | { upsertRows: unknown[]; rowOrder?: string[] };
    rows?: unknown[] | null;
    maxSeq?: number;
  };
}): { kind: 'rows'; rows: TimelineRow[] } | { kind: 'stale' } {
  const nextMaxSeq = typeof args.timeline.maxSeq === 'number' ? args.timeline.maxSeq : args.prevMaxSeq;
  if (args.useDelta && args.timeline.delta) {
    // A metadata-only refresh must not rebuild every view row and observer.
    if (args.timeline.delta.rowOrder === undefined && args.timeline.delta.upsertRows.length === 0) {
      return { kind: 'rows', rows: args.prevRows as TimelineRow[] };
    }
    const merged = applyTimelineDelta(args.prevRows, args.timeline.delta as TimelineDelta);
    if (merged == null) return { kind: 'stale' };
    return {
      kind: 'rows',
      rows: retainLatestTimelineWindow(
        { maxSeq: args.prevMaxSeq, rows: args.prevRows },
        { maxSeq: nextMaxSeq, rows: merged }
      ).rows as TimelineRow[]
    };
  }
  if (args.useDelta && Array.isArray(args.timeline.rows) && args.timeline.rows.length === 0 && !args.timeline.delta) {
    return { kind: 'stale' };
  }
  const nextRows = (args.timeline.rows as TimelineRow[] | null | undefined) ?? [];
  return {
    kind: 'rows',
    rows: retainLatestTimelineWindow(
      { maxSeq: args.prevMaxSeq, rows: args.prevRows },
      { maxSeq: nextMaxSeq, rows: nextRows }
    ).rows as TimelineRow[]
  };
}
