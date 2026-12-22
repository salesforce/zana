import {
  conversationRosterMetadata,
  type ConversationRosterMetadata,
  getConversationLaunchParent,
  getEnvironment,
  hasPendingInteractionForThread,
  hasPendingPeerReviewForThread,
  getThreadPermissionPolicy,
  maxConversationEventSequenceByThreadIds,
  nextConversationEventSequence,
  type ConversationThreadRow,
  type ConversationLaunchParent
} from '@zana-ai/zcc-db';
import type { ThreadActivityState, ThreadRuntimeState } from '@zana-ai/zcc-domain/thread-runtime';
import type { ProductHttpContext } from '../../http/product-context.js';
import { resolveConversationRuntimeState } from './conversation-runtime-display.js';
import { loadThreadReads, peekThreadReadSeq } from './thread-reads.js';
import { threadActivityForConversation } from './conversation-thread-activity.js';
import type { ThreadPermissionPolicyView } from '@zana-ai/zcc-server-contract';

export interface ConversationThreadView {
  id: string;
  projectId: string;
  hostId: string;
  environmentId: string | null;
  providerId: string;
  status: ConversationThreadRow['status'];
  originKind: ConversationThreadRow['originKind'];
  visibility: ConversationThreadRow['visibility'];
  title: string | null;
  providerThreadId: string | null;
  parentThreadId: string | null;
  launchParent: ConversationLaunchParent | null;
  pinnedAt: number | null;
  pinOrder: number | null;
  archivedAt: number | null;
  createdAt: number;
  updatedAt: number;
  cwd: string | null;
  branchName: string | null;
  isWorktree: boolean;
  hasPendingInteraction: boolean;
  hasPendingPeerReview?: boolean;
  lastReadSeq: number | null;
  maxSeq: number;
  activity: ThreadActivityState;
  runtime: ThreadRuntimeState;
  /** Requested vs applied permission policy; null until the first acknowledged change (zana#772). */
  permissionPolicy: ThreadPermissionPolicyView | null;
}

const UNCONFIRMED_FAILURE_REASONS: ReadonlySet<string> = new Set([
  'host-restarted',
  'host-disconnected',
  'server-restarted',
  'timed-out',
  'unknown-outcome'
]);

export function permissionPolicyViewOf(row: ReturnType<typeof getThreadPermissionPolicy>): ThreadPermissionPolicyView | null {
  if (!row) return null;
  return {
    requested: row.requestedMode,
    applied: row.appliedMode,
    revision: row.revision,
    status: row.status,
    reason: row.reason,
    unconfirmed: row.appliedMode === null
      || (row.status === 'failed' && row.reason !== null && UNCONFIRMED_FAILURE_REASONS.has(row.reason)),
    updatedAt: row.updatedAt
  };
}

export function conversationThreadView(
  ctx: ProductHttpContext,
  thread: ConversationThreadRow,
  extras?: { lastReadSeq?: number | null; maxSeq?: number; activity?: ThreadActivityState; metadata?: ConversationRosterMetadata }
): ConversationThreadView {
  const metadata = extras?.metadata;
  const environment = !metadata && thread.environmentId ? getEnvironment(ctx.db, thread.environmentId) : null;
  const lastReadSeq = extras && 'lastReadSeq' in extras
    ? extras.lastReadSeq ?? null
    : peekThreadReadSeq(ctx.dataDir, thread.id);
  const maxSeq = extras?.maxSeq ?? Math.max(0, nextConversationEventSequence(ctx.db, thread.id) - 1);
  const activity = extras?.activity ?? threadActivityForConversation(ctx, thread, maxSeq);
  return {
    ...thread,
    launchParent: metadata ? metadata.launchParent : getConversationLaunchParent(ctx.db, thread),
    cwd: metadata?.cwd ?? environment?.path ?? null,
    branchName: metadata?.branchName ?? environment?.branchName ?? null,
    isWorktree: metadata?.isWorktree ?? environment?.isWorktree ?? false,
    hasPendingInteraction: metadata?.hasPendingInteraction ?? hasPendingInteractionForThread(ctx.db, thread.id),
    hasPendingPeerReview: thread.visibility === 'visible' && thread.archivedAt === null
      && (metadata?.hasPendingPeerReview ?? hasPendingPeerReviewForThread(ctx.db, thread.id)),
    lastReadSeq,
    maxSeq,
    activity,
    runtime: resolveConversationRuntimeState(ctx, thread),
    permissionPolicy: permissionPolicyViewOf(metadata ? metadata.policy : getThreadPermissionPolicy(ctx.db, thread.id))
  };
}

export function conversationThreadViews(
  ctx: ProductHttpContext,
  threads: readonly ConversationThreadRow[]
): ConversationThreadView[] {
  const ids = threads.map(thread => thread.id);
  const maxById = maxConversationEventSequenceByThreadIds(ctx.db, ids);
  const reads = loadThreadReads(ctx.dataDir, ids);
  const metadata = conversationRosterMetadata(ctx.db, ids);
  return threads.map((thread) => {
    const maxSeq = maxById[thread.id] ?? 0;
    return conversationThreadView(ctx, thread, {
      metadata: metadata.get(thread.id),
      lastReadSeq: Object.prototype.hasOwnProperty.call(reads, thread.id) ? reads[thread.id]! : null,
      maxSeq,
      activity: threadActivityForConversation(ctx, thread, maxSeq)
    });
  });
}
