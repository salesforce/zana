import type { ThreadListItem } from '../../thread-store.js';
import { isUnreadThread } from '../../lib/unread-threads.js';
import { threadRailStatus } from '../fleet-item.js';

export type PrimaryAssistantStatus =
  | { kind: 'attention'; label: string }
  | { kind: 'working'; label: string }
  | { kind: 'unread'; label: string }
  | { kind: 'idle'; label: string };

/**
 * Summarise the assistant's conversation threads and the hidden job threads they
 * launched. Attention outranks work, which outranks an unseen finished reply.
 */
export function primaryAssistantStatus(
  threads: readonly ThreadListItem[],
  conversationIds: ReadonlySet<string>,
  activeThreadId: string | null
): PrimaryAssistantStatus {
  let attention = 0;
  let working = 0;
  let unread = 0;
  for (const thread of threads) {
    if (thread.archivedAt) continue;
    const own = conversationIds.has(thread.id);
    if (!own && !(thread.parentThreadId && conversationIds.has(thread.parentThreadId))) continue;
    const status = threadRailStatus(thread);
    if (status === 'Needs you' || status === 'Error') attention += 1;
    else if (status === 'Working') working += 1;
    // Only conversations the user reads count as unread; job output lands back in them.
    else if (own && thread.id !== activeThreadId && isUnreadThread(thread)) unread += 1;
  }
  if (attention) return { kind: 'attention', label: 'Needs review' };
  if (working) return { kind: 'working', label: working > 1 ? `${working} working` : 'Working' };
  if (unread) return { kind: 'unread', label: unread > 1 ? `${unread} unread` : 'Unread' };
  return { kind: 'idle', label: 'Your super agent' };
}
