import { Copy, CornerUpLeft, Ellipsis, GitFork, Link, MessageSquare, Pencil } from 'lucide-react';
import { useCallback, useState } from 'react';
import { product } from '../../../lib/product-client.js';
import { ThreadToolMenu, type ThreadToolMenuItem } from '../secondary-panel/ThreadToolMenu.js';

export interface MessageAction extends ThreadToolMenuItem {
  testId?: string;
}

function MessageActionButton({ action }: { action: MessageAction }) {
  return <button type="button" className="thread-message-action" aria-label={action.label} data-tooltip={action.label}
    data-testid={action.testId} onClick={action.run}>
    {action.icon ?? action.label}
  </button>;
}

function GroupedMessageActions({ copy, onReply, items }: {
  copy?: MessageAction;
  onReply?: () => void;
  items: MessageAction[];
}) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const close = useCallback((restoreFocus: boolean) => {
    if (restoreFocus) anchor?.focus();
    setAnchor(null);
  }, [anchor]);
  const menuLabel = 'More message actions';

  return <>
    {onReply && <button type="button" className="thread-message-action bot-message-reply"
      aria-label="Reply in thread" data-testid="bot-reply-in-thread" onClick={onReply}>
      <MessageSquare size={16} aria-hidden="true" />
      <span>Reply in thread</span>
    </button>}
    {copy && <MessageActionButton action={copy} />}
    {items.length > 0 && <button type="button" className="thread-message-action"
      aria-label={menuLabel} aria-haspopup="menu" aria-expanded={Boolean(anchor)} data-tooltip="More"
      onClick={event => setAnchor(anchor ? null : event.currentTarget)}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' && !anchor) {
          event.preventDefault();
          setAnchor(event.currentTarget);
        }
      }}>
      <Ellipsis size={16} aria-hidden="true" />
    </button>}
    {anchor && items.length > 0 && <ThreadToolMenu anchor={anchor} label={menuLabel} items={items} onClose={close} hideTitle />}
  </>;
}

export function MessageActionBar({
  text,
  threadId,
  sourceSeqEnd,
  onCopy,
  onEdit,
  onSendToMain,
  onFork,
  showFork = false,
  extraActions = [],
  onReply,
  grouped = false
}: {
  text: string;
  threadId?: string;
  sourceSeqEnd?: number;
  onCopy?: (text: string) => void;
  onEdit?: () => void;
  onSendToMain?: () => void;
  onFork?: (sourceSeqEnd?: number) => void;
  showFork?: boolean;
  extraActions?: MessageAction[];
  onReply?: () => void;
  grouped?: boolean;
}) {
  const copy: MessageAction | undefined = onCopy && text ? {
    id: 'copy', label: 'Copy message', icon: <Copy size={16} aria-hidden="true" />, testId: 'thread-copy-message',
    run: () => onCopy(text)
  } : undefined;
  const actions: MessageAction[] = [];
  if (onCopy && threadId && sourceSeqEnd != null) actions.push({
    id: 'link', label: 'Copy message link', icon: <Link size={16} aria-hidden="true" />,
    run: () => onCopy(new URL(`/threads/${encodeURIComponent(threadId)}?message=${sourceSeqEnd}`, window.location.origin).href)
  });
  if (onEdit) actions.push({
    id: 'edit', label: 'Edit message', icon: <Pencil size={16} aria-hidden="true" />, testId: 'thread-edit-message', run: onEdit
  });
  if (onSendToMain && text) actions.push({
    id: 'send-to-main', label: 'Send to main thread', icon: <CornerUpLeft size={16} aria-hidden="true" />,
    testId: 'thread-send-to-main', run: onSendToMain
  });
  if (showFork && threadId) actions.push({
    id: 'fork', label: 'Fork from this message', icon: <GitFork size={16} aria-hidden="true" />, testId: 'thread-fork-message',
    run: () => {
      if (onFork) onFork(sourceSeqEnd);
      else void product.threads.fork(threadId, sourceSeqEnd != null ? { sourceSeqEnd } : undefined);
    }
  });
  const overflow = [...actions, ...extraActions.map((action, index) => (
    index === 0 && actions.length > 0 ? { ...action, separatorBefore: true } : action
  ))];
  if (!copy && !onReply && overflow.length === 0) return null;

  return <div className={grouped ? 'thread-message-actions is-grouped' : 'thread-message-actions'}
    role="group" aria-label="Message actions" data-testid="thread-message-action-bar">
    {grouped
      ? <GroupedMessageActions copy={copy} onReply={onReply} items={overflow} />
      : <>
        {copy && <MessageActionButton action={copy} />}
        {overflow.map(action => <MessageActionButton key={action.id} action={action} />)}
      </>}
  </div>;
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
