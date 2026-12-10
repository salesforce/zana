import { Link, Copy, CornerUpLeft, GitFork, Pencil } from 'lucide-react';
import type { ReactNode } from 'react';
import { product } from '../../../lib/product-client.js';

export function MessageActionBar({
  text,
  threadId,
  sourceSeqEnd,
  onCopy,
  onEdit,
  onSendToMain,
  onFork,
  showFork = false,
  pluginActions
}: {
  text: string;
  threadId?: string;
  sourceSeqEnd?: number;
  onCopy?: (text: string) => void;
  onEdit?: () => void;
  onSendToMain?: () => void;
  onFork?: (sourceSeqEnd?: number) => void;
  showFork?: boolean;
  pluginActions?: ReactNode;
}) {
  if (!text && !pluginActions && !onEdit && !onSendToMain && !showFork) return null;
  return (
    <div className="thread-message-actions" role="group" aria-label="Message actions" data-testid="thread-message-action-bar">
      {onCopy && text ? (
        <button
          type="button"
          className="thread-message-action"
          aria-label="Copy message"
          data-tooltip="Copy message"
          data-testid="thread-copy-message"
          onClick={() => onCopy(text)}
        >
          <Copy size={16} />
        </button>
      ) : null}
      {onCopy && threadId && sourceSeqEnd != null && <button type="button" className="thread-message-action" aria-label="Copy message link" data-tooltip="Copy message link"
        onClick={() => onCopy(new URL(`/threads/${encodeURIComponent(threadId)}?message=${sourceSeqEnd}`, window.location.origin).href)}><Link size={16} /></button>}
      {onEdit ? (
        <button
          type="button"
          className="thread-message-action"
          aria-label="Edit message"
          data-tooltip="Edit message"
          data-testid="thread-edit-message"
          onClick={onEdit}
        >
          <Pencil size={16} />
        </button>
      ) : null}
      {onSendToMain && text ? (
        <button
          type="button"
          className="thread-message-action"
          aria-label="Send to main thread"
          data-tooltip="Send to main thread"
          data-testid="thread-send-to-main"
          onClick={onSendToMain}
        >
          <CornerUpLeft size={16} />
        </button>
      ) : null}
      {showFork && threadId ? (
        <button
          type="button"
          className="thread-message-action"
          aria-label="Fork from this message"
          data-tooltip="Fork from this message"
          data-testid="thread-fork-message"
          onClick={() => {
            if (onFork) {
              onFork(sourceSeqEnd);
              return;
            }
            void product.threads.fork(threadId, sourceSeqEnd != null ? { sourceSeqEnd } : undefined);
          }}
        >
          <GitFork size={16} />
        </button>
      ) : null}
      {pluginActions}
    </div>
  );
}

/** Render cap for a collapsed user message. The visible collapse is height-based;
 * this only keeps huge pastes from rendering in full while collapsed. */
export const USER_MESSAGE_CHAR_CAP = 4096;

export function visibleMessageText(text: string, expanded: boolean, cap = USER_MESSAGE_CHAR_CAP): string {
  if (expanded || text.length <= cap) return text;
  const clipped = `${text.slice(0, cap).trimEnd()}…`;
  // An odd fence count means the cut landed inside a code block; close it so
  // the rest of the preview does not render as code.
  return (clipped.match(/^[ \t]*```/gmu)?.length ?? 0) % 2 === 1 ? `${clipped}\n\`\`\`` : clipped;
}

export function canEditConversationMessage(
  row: { role: string; turnRequest: { kind: string; status: string } | null },
  threadIdle: boolean
): boolean {
  return (
    threadIdle
    && row.role === 'user'
    && row.turnRequest?.kind === 'message'
    && row.turnRequest.status === 'accepted'
  );
}
