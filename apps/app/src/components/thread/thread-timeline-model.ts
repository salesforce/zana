import type { AgentState } from '@zana-ai/zcc-domain/product';
import type { ActiveThinking, ThreadTimelinePendingTodos } from '@zana-ai/zcc-domain/thread-runtime';
import type { TimelineRow } from '@zana-ai/zcc-server-contract';

export type ThreadAgentStateInput = {
  status: string;
  hasPendingInteraction?: boolean;
  hasPendingPeerReview?: boolean;
  activity?: { activeBackgroundCommandCount?: number } | null;
};

/** Live copy while a thread is busy and not streaming a thought. */
export const THREAD_WORKING_PHRASES = [
  'Planning next move',
  'Weighing the options',
  'Mapping the next step',
  'Choosing an approach',
  'Lining up the work',
  'Gathering context',
  'Charting a course',
  'Sorting the pieces',
  'Finding the angle',
  'Setting the next play'
] as const;

export function threadWorkingPhraseIndex(tick: number): number {
  const count = THREAD_WORKING_PHRASES.length;
  return ((tick % count) + count) % count;
}

export function threadWorkingPhrase(tick: number): string {
  return THREAD_WORKING_PHRASES[threadWorkingPhraseIndex(tick)]!;
}

/** Advance the roster when the busy indicator hides; hold the tick otherwise. */
export function nextWorkingPhraseTick(tick: number, wasActive: boolean, isActive: boolean): number {
  return wasActive && !isActive ? tick + 1 : tick;
}

export function threadWorkingIndicatorLabel(thinking: boolean, phrase: string): string {
  return thinking ? 'Thinking…' : `${phrase}…`;
}

/** Busy-span clock: hidden for the first second, then `12s`, `1m 05s`, `1h 02m`. */
export function formatWorkingElapsed(ms: number): string | null {
  const seconds = Math.floor(ms / 1000);
  if (!Number.isFinite(seconds) || seconds < 1) return null;
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

const THINKING_PEEK_MAX = 160;

/** Latest streamed reasoning line, tail-clipped so the newest words stay visible. */
export function thinkingPeek(text: string): string {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  const last = lines[lines.length - 1] ?? '';
  if (last.length <= THINKING_PEEK_MAX) return last;
  const tail = last.slice(-THINKING_PEEK_MAX);
  const wordStart = tail.indexOf(' ');
  return `…${wordStart > 0 ? tail.slice(wordStart + 1) : tail}`;
}

export function isRunningThreadRuntimeDisplayStatus(status: string): boolean {
  switch (status) {
    case 'active':
    case 'host-reconnecting':
    case 'provisioning':
    case 'starting':
    case 'stopping':
      return true;
    default:
      return false;
  }
}

export function isBusyThreadStatus(status: string): boolean {
  return isRunningThreadRuntimeDisplayStatus(status);
}

/** BB showOngoingIndicator: leftover thinking does not keep a dead turn live. */
export function showOngoingThreadWork(
  status: string,
  waitingOnUser = false
): boolean {
  if (waitingOnUser) return false;
  if (status === 'stopping') return false;
  return isRunningThreadRuntimeDisplayStatus(status);
}

const USER_WAIT_WORK_KINDS = new Set(['question', 'approval']);

/** Tools and explicit operations (e.g. compaction) replace generic busy copy. */
export function timelineHasRunningWork(rows: readonly TimelineRow[] | null | undefined): boolean {
  if (!rows?.length) return false;
  for (const row of rows) {
    if (row.kind === 'turn') {
      if (timelineHasRunningWork(row.children)) return true;
      continue;
    }
    if (row.kind === 'system' && row.systemKind === 'operation' && row.status === 'pending') return true;
    if (row.kind !== 'work') continue;
    if (USER_WAIT_WORK_KINDS.has(row.workKind)) continue;
    if (row.status === 'pending') return true;
    if (row.workKind === 'delegation' && timelineHasRunningWork(row.childRows)) return true;
  }
  return false;
}

/** True when the latest timeline row is a retry/reconnect still in flight. */
export function timelineHasInFlightRetry(rows: readonly TimelineRow[] | null | undefined): boolean {
  if (!rows?.length) return false;
  return rowEndsWithInFlightRetry(rows[rows.length - 1]!);
}

function rowEndsWithInFlightRetry(row: TimelineRow): boolean {
  if (row.kind === 'turn') {
    const last = row.children?.at(-1);
    return last ? rowEndsWithInFlightRetry(last) : false;
  }
  if (row.kind !== 'system') return false;
  if (row.systemKind === 'reconnect') return true;
  return row.systemKind === 'error' && isProviderRetryDetail(row.detail);
}

function isProviderRetryDetail(detail: string | null): boolean {
  return typeof detail === 'string' && /API retry \d+\/\d+/i.test(detail);
}

export function shouldShowThreadStop(
  threadId: string | undefined,
  status: string | undefined,
  inFlightRetry = false
): boolean {
  if (!threadId) return false;
  if (isBusyThreadStatus(status ?? '')) return true;
  // Retrying provider errors can land as `error` while the SDK is still
  // backing off. Keep Stop available so the user can abort the retry loop.
  return status === 'error' && inFlightRetry;
}

/** Map a conversation-thread status onto the agent-board lanes. */
export function threadStatusToAgentState(
  status: string,
  waitingOnUser = false,
  activity?: { activeBackgroundCommandCount?: number } | null
): AgentState {
  if (status === 'error') return 'idle';
  if (waitingOnUser) return 'blocked';
  if (isBusyThreadStatus(status)) return 'working';
  if ((activity?.activeBackgroundCommandCount ?? 0) > 0) return 'working';
  return 'idle';
}

export function threadAgentState(thread: ThreadAgentStateInput): AgentState {
  if (thread.hasPendingPeerReview) return 'blocked';
  return threadStatusToAgentState(thread.status, thread.hasPendingInteraction, thread.activity);
}

/** Visual tone for a thread status chip/dot. Errors keep the danger look without
 *  borrowing the `blocked` / "Needs you" lane — a failed run is not a prompt. */
export function threadStatusTone(
  status: string,
  waitingOnUser = false
): AgentState | 'error' {
  if (status === 'error') return 'error';
  return threadStatusToAgentState(status, waitingOnUser);
}

export function threadStatusLabel(
  status: string,
  waitingOnUser = false,
  thinking?: ActiveThinking | null,
  workingPhrase: string = THREAD_WORKING_PHRASES[0]
): string {
  const trimmed = status.trim();
  if (!trimmed) return '';
  if (trimmed === 'error') return 'Error';
  if (trimmed === 'host-reconnecting') return 'Waiting for reconnection';
  if (trimmed === 'waiting-for-host') return 'Waiting for host';
  if (waitingOnUser) return 'Needs you';
  if (isBusyThreadStatus(trimmed)) return thinking ? 'Thinking' : workingPhrase;
  if (trimmed === 'idle') return 'Idle';
  return trimmed.replace(/-/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
}

export function timelineRowsAwaitUser(rows: readonly TimelineRow[] | null | undefined): boolean {
  if (!rows?.length) return false;
  for (const row of rows) {
    if (row.kind === 'turn') {
      if (timelineRowsAwaitUser(row.children)) return true;
      continue;
    }
    if (row.kind !== 'work') continue;
    if (row.workKind === 'question') {
      if (row.lifecycle === 'pending' || row.lifecycle === 'resolving') return true;
      continue;
    }
    if (row.workKind === 'approval') {
      if (row.lifecycle === 'waiting' || row.lifecycle === 'pending' || row.lifecycle === 'resolving') {
        return true;
      }
      continue;
    }
    if (row.workKind === 'delegation' && timelineRowsAwaitUser(row.childRows)) return true;
  }
  return false;
}

export function visiblePendingTodos(
  todos: ThreadTimelinePendingTodos | null | undefined
): ThreadTimelinePendingTodos | null {
  if (!todos?.items.length) return null;
  if (todos.items.every((item) => item.status === 'completed')) return null;
  return todos;
}

/**
 * Composer checklist is a mid-turn fallback. Once durable plan tasks exist,
 * PlanExecutionCard (timeline) and ThreadPlanPanel own the list.
 */
export function composerVisibleTodos(
  todos: ThreadTimelinePendingTodos | null | undefined,
  durableTaskCount: number
): ThreadTimelinePendingTodos | null {
  if (durableTaskCount > 0) return null;
  return visiblePendingTodos(todos);
}

export function workRowBody(row: {
  workKind?: string;
  output?: string;
  change?: {
    path?: string;
    diff?: string | null;
    diffStats?: { added: number; removed: number };
  };
  queries?: string[];
  url?: string;
  path?: string;
  description?: string;
  summary?: string | null;
  questions?: unknown;
}): string {
  switch (row.workKind) {
    case 'command':
    case 'tool':
    case 'delegation':
      return typeof row.output === 'string' ? row.output : '';
    case 'file-change': {
      const stats = row.change?.diffStats;
      const tally = stats && (stats.added > 0 || stats.removed > 0)
        ? `+${stats.added} −${stats.removed}`
        : '';
      return [row.change?.path, tally, row.change?.diff].filter(Boolean).join('\n');
    }
    case 'web-search':
      return (row.queries ?? []).join('\n');
    case 'web-fetch':
      return row.url ?? '';
    case 'image-view':
      return row.path ?? '';
    case 'workflow':
      return row.summary || row.description || '';
    case 'question':
      return Array.isArray(row.questions)
        ? row.questions.map((question) => {
          if (question && typeof question === 'object' && 'prompt' in question) {
            return String((question as { prompt: unknown }).prompt);
          }
          return '';
        }).filter(Boolean).join('\n')
        : '';
    default:
      return '';
  }
}
