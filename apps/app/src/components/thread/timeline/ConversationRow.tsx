import { validPromptReferences, relocatePromptReferences } from '@zana-ai/zcc-domain/thread-runtime';
import { peerMessageDisplay, peerMessageSource } from './peer-message.js';
import { MessageSourceHeader, messageSourceStyle } from './MessageSourceHeader.js';
import { compactReferenceText, ContextReferenceMessage } from '../../composer/ContextReferenceMessage.js';
import { memo, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useCompactLayout } from '../../../hooks/useCompactLayout.js';
import { StickyPromptSummary } from './StickyPromptSummary.js';
import { MobileMessagePreview } from './MobileMessagePreview.js';
import { MarkdownContent } from '../../MarkdownContent.js';
import type { ThreadTimelineViewRow } from '@zana-ai/zcc-thread-view';
import { mentionPillLabel } from './mention-pills.js';
import { PluginMarkdownDirectives } from '../../../plugins/PluginMarkdownDirectives.js';
import { PluginSlotBoundary } from '../../../plugins/PluginSlotBoundary.js';
import { listMessageActions, subscribePluginSlots } from '../../../plugins/plugin-slots.js';
import { useRevealThreadPanel } from '../../../plugins/thread-panel-owner.js';
import { openPluginThreadPanel } from '../../../plugins/plugin-thread-panel.js';
import { conversationImageSrc } from '../../../lib/prompt-attachments.js';
import { extractInlineThreadImages, threadImageStubLabel } from './thread-inline-images.js';
import { mergeLightboxItems, type ThreadLightboxItem } from './thread-image-lightbox.js';
import { ThreadDisplayedImage } from './ThreadDisplayedImage.js';
import { splitStreamingMarkdown } from './streaming-markdown-split.js';
import { repairStreamingMarkdownTail } from './repair-streaming-markdown-tail.js';
import {
  canEditConversationMessage,
  MessageActionBar,
  USER_MESSAGE_CHAR_CAP,
  type MessageAction,
  visibleMessageText
} from './MessageActionBar.js';
import { useMessageOverflow } from './useMessageOverflow.js';
import { resolveIcon } from '../../../lib/resolveIcon.js';
import { product } from '../../../lib/product-client.js';
import { readTrimmedSelection } from '../secondary-panel/SecondaryPanelSelectionActions.js';
import type { ThreadChatMessageAction } from '@zana-ai/zcc-plugin-sdk/app';
import { conversationFilePreviewPaths, isPreviewableConversationPath } from '../../markdown-local-file.js';
import { dispatchThreadOpenFile } from '../secondary-panel/useThreadOpenFileSignal.js';
import { ThreadOpenFilePreviewButton } from './TimelineTitleView.js';
import { TimelineWorkGlyph } from './TimelineWorkGlyph.js';
import { ThreadImageLightbox } from './ThreadImageLightbox.js';
import { PlanExecutionCard } from './PlanExecutionCard.js';
import type { PlanExecutionView } from './plan-execution-card.js';

// Match the entire raw message before Markdown processing can remove code indentation.
function browserCompletionTitle(text: string): string | undefined {
  const match = /^(?:\r?\n)*::browser-complete\{title="((?:[^"\\\r\n]|\\["\\])*)"\}[ \t]*(?:\r?\n)*$/u.exec(text);
  return match?.[1].replace(/\\(["\\])/gu, '$1').trim() || undefined;
}

function userRequestLabel(row: Extract<ThreadTimelineViewRow, { kind: 'conversation' }>): string | null {
  if (row.role !== 'user') return null;
  // The source header already says who sent it; "Steer" would read as yours.
  if (row.messageSource || peerMessageDisplay(row)) return null;
  if (row.systemMessageKind !== 'unlabeled') {
    return row.systemMessageKind.replace(/-/g, ' ');
  }
  const request = row.turnRequest;
  if (request.status === 'cancelled') return request.kind === 'steer' ? 'Steer cancelled' : 'Cancelled';
  if (request.kind === 'steer') return request.status === 'rejected' ? 'Steer rejected' : 'Steer';
  if (request.status === 'rejected') return 'Rejected';
  return null;
}

export const ConversationRow = memo(function ConversationRow({
  replies,
  postHeader,
  onPostReply,
  row,
  onCopy,
  threadId,
  originPluginId,
  projectId,
  parentThreadId,
  threadIdle = false,
  streaming = false,
  onFork,
  messageActions,
  includePluginMessageActions = true,
  planExecution,
  filePathHints,
  forceExpanded = false,
  onMessageExpand
}: {
  replies?: React.ReactNode;
  postHeader?: (toolbar?: React.ReactNode) => React.ReactNode;
  onPostReply?: () => void;
  row: Extract<ThreadTimelineViewRow, { kind: 'conversation' }>;
  onCopy?: (text: string) => void;
  threadId?: string;
  originPluginId?: string;
  projectId?: string | null;
  parentThreadId?: string | null;
  threadIdle?: boolean;
  streaming?: boolean;
  onFork?: (sourceSeqEnd?: number) => void;
  messageActions?: readonly ThreadChatMessageAction[];
  includePluginMessageActions?: boolean;
  planExecution?: PlanExecutionView | null;
  filePathHints?: readonly string[];
  forceExpanded?: boolean;
  onMessageExpand?: () => void;
}) {
  const compact = useCompactLayout();
  const mobileUser = compact && row.role === 'user';
  const testId = row.role === 'assistant' ? 'thread-assistant-text' : 'thread-user-text';
  const mentions = row.role === 'user' ? row.mentions : [];
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    if (mobileUser && forceExpanded) setExpanded(true);
  }, [mobileUser, forceExpanded]);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(row.text ?? '');
  const [saving, setSaving] = useState(false);
  const [lightbox, setLightbox] = useState<{ src: string; name: string } | null>(null);
  const references = useMemo(() => validPromptReferences(row.text ?? '', row.role === 'user' ? row.references : undefined), [row]);
  const peer = peerMessageDisplay(row);
  const source = row.role !== 'user' ? null
    : row.messageSource ?? (peer && row.role === 'user' && row.senderThreadId ? peerMessageSource(peer, row.senderThreadId) : null);
  const browserTitle = row.role === 'assistant' ? browserCompletionTitle(row.text ?? '') : undefined;
  const extracted = useMemo(
    () => browserTitle
      ? { text: browserTitle, images: [] }
      : extractInlineThreadImages(compactReferenceText(peer?.text ?? row.text ?? '', references)),
    [browserTitle, peer?.text, row.text, references]
  );
  const text = extracted.text.trim();
  // User prompts collapse by rendered height (mobile has its own preview) and
  // keep a render cap for huge pastes; assistant replies always render in full.
  const collapsible = row.role === 'user' && !mobileUser && !editing;
  const visibleText = row.role === 'user' ? visibleMessageText(extracted.text, expanded) : extracted.text;
  const collapsibleRef = useRef<HTMLDivElement>(null);
  const overflowing = useMessageOverflow(collapsibleRef, collapsible && !expanded, visibleText);
  const showOverflowToggle = collapsible
    && (expanded || overflowing || extracted.text.length > USER_MESSAGE_CHAR_CAP);
  const imageRefs = useMemo(() => {
    const refs: Array<{ id: string; name: string; path: string }> = [];
    const seen = new Set<string>();
    const push = (id: string, path: string, name: string) => {
      if (!path || seen.has(path)) return;
      seen.add(path);
      refs.push({ id, name, path });
    };
    if (row.role === 'user') {
      for (const [index, src] of (row.attachments?.imageUrls ?? []).entries()) {
        push(`url-${index}`, src, 'Attached image');
      }
      for (const [index, path] of (row.attachments?.localImagePaths ?? []).entries()) {
        push(`local-${index}`, path, path.split(/[\\/]/u).pop() ?? 'Attached image');
      }
    }
    for (const [index, image] of extracted.images.entries()) {
      push(`inline-${index}`, image.src, image.alt || threadImageStubLabel(image.src));
    }
    return refs;
  }, [extracted.images, row.attachments, row.role]);
  const galleryItems = useMemo(() => {
    const items: ThreadLightboxItem[] = [];
    const seen = new Set<string>();
    for (const image of imageRefs) {
      const src = conversationImageSrc(projectId, image.path) ?? image.path;
      if (!src || seen.has(src)) continue;
      seen.add(src);
      items.push({ src, alt: image.name });
    }
    return items;
  }, [imageRefs, projectId]);
  const fileNames = row.role === 'user' ? (row.attachments?.localFilePaths ?? []) : [];
  const previewRoots = row.previewRoots;
  const previewPaths = useMemo(
    () => browserTitle ? [] : conversationFilePreviewPaths(row.text ?? '', fileNames)
      .filter((path) => fileNames.includes(path) || isPreviewableConversationPath(path, previewRoots)),
    [browserTitle, fileNames, previewRoots, row.text]
  );
  const revealPanel = useRevealThreadPanel();
  const actions = useSyncExternalStore(subscribePluginSlots, listMessageActions, listMessageActions);
  const streamingSplit = useMemo(
    () => (streaming && row.role === 'assistant' ? splitStreamingMarkdown(extracted.text) : null),
    [extracted.text, row.role, streaming]
  );
  const streamingTail = streamingSplit
    ? repairStreamingMarkdownTail(streamingSplit.tail)
    : null;
  const requestLabel = userRequestLabel(row);
  const cancelEdit = () => {
    setEditing(false);
    setDraft(row.text ?? '');
  };
  const isCompletedReply = !!threadId && row.role === 'assistant' && !streaming && !!text && row.sourceSeqEnd > 0;
  const pluginActions: MessageAction[] = includePluginMessageActions
    ? actions.filter(action => action.scope !== 'owned-replies'
      || (action.pluginId === originPluginId && isCompletedReply)).map(action => {
      const Icon = action.icon ? resolveIcon(action.icon) : null;
      return {
        id: `plugin:${action.pluginId}/${action.id}:${action.generation}`,
        label: action.title,
        icon: Icon ? <PluginSlotBoundary pluginId={action.pluginId} generation={action.generation} fallback={null}>
          <Icon size={16} aria-hidden="true" />
        </PluginSlotBoundary> : null,
        run: () => {
          const selectedText = readTrimmedSelection() ?? undefined;
          void action.run({
            threadId: threadId ?? '',
            message: {
              id: row.id,
              threadId: threadId ?? '',
              role: row.role,
              text,
              sourceSeqEnd: row.sourceSeqEnd ?? 0
            },
            ...(selectedText ? { selectedText } : {}),
            openPanel(options) {
              const opened = openPluginThreadPanel({
                pluginId: action.pluginId,
                threadId: threadId ?? null,
                actionId: options.actionId,
                title: options.title,
                params: options.params ?? null
              });
              if (opened) revealPanel?.();
              return opened;
            }
          });
        }
      };
    }) : [];
  const localActions: MessageAction[] = (messageActions ?? [])
    .filter(action => !action.roles || action.roles.includes(row.role))
    .map(action => {
      const Icon = action.icon ? resolveIcon(action.icon) : null;
      return {
        id: `local:${action.id}`,
        label: action.title,
        icon: Icon ? <Icon size={16} aria-hidden="true" /> : null,
        testId: `thread-chat-message-action-${action.id}`,
        run: () => {
          void action.run({
            id: row.id,
            threadId: threadId ?? '',
            role: row.role,
            text,
            sourceSeqEnd: row.sourceSeqEnd ?? 0
          });
        }
      };
    });
  const isUserPrompt = row.role === 'user' && row.initiator === 'user' && !source;
  const inBotByline = Boolean(postHeader) && (row.role === 'assistant' || isUserPrompt);
  const actionBar = editing ? null : <MessageActionBar
    text={text}
    threadId={threadId}
    sourceSeqEnd={row.sourceSeqEnd}
    onCopy={onCopy}
    onEdit={!source && canEditConversationMessage(row, threadIdle) ? () => {
      setDraft(row.text ?? '');
      setEditing(true);
    } : undefined}
    onSendToMain={row.role === 'assistant' && parentThreadId && includePluginMessageActions ? () => {
      void product.threads.createQueuedMessage(parentThreadId, { text });
    } : undefined}
    onFork={onFork}
    showFork={row.role === 'assistant'}
    extraActions={[...localActions, ...pluginActions]}
    onReply={onPostReply}
    grouped={inBotByline || isUserPrompt}
  />;
  const header = postHeader?.(inBotByline ? actionBar : undefined);
  return (
    <>
    <article
      className={`thread-timeline-row is-${row.role}${header ? ' is-bot-post' : ''}${source ? ' is-sourced' : ''}${editing ? ' is-editing' : ''}`}
      style={source ? messageSourceStyle(source) : undefined}
      data-testid={testId}
      data-row-id={row.id}
      data-thread-search-markdown=""
      data-streaming={streaming ? 'true' : undefined}
    >
      {header}
      {requestLabel ? (
        <span className="thread-message-request-label" data-testid="thread-message-request-label">
          {requestLabel}
        </span>
      ) : null}
      <div className="thread-timeline-bubble">
        {source ? <MessageSourceHeader source={source} /> : null}
        <MobileMessagePreview
          enabled={mobileUser && !editing}
          expanded={expanded}
          onExpandedChange={(next) => {
            onMessageExpand?.();
            setExpanded(next);
          }}
        >
          {imageRefs.length > 0 ? (
            <div className="composer-image-thumbs" aria-label="Attached images">
              {imageRefs.map((image) => {
                const readySrc = conversationImageSrc(projectId, image.path);
                return (
                  <div key={image.id} className="composer-image-thumb">
                      <ThreadDisplayedImage
                        path={readySrc ?? image.path}
                        threadId={threadId}
                        alt={image.name}
                        variant="thumb"
                        onOpen={(_src, name) => setLightbox({ src: readySrc ?? image.path, name })}
                      />
                  </div>
                );
              })}
            </div>
          ) : null}
          {fileNames.length > 0 ? (
            <ul className="thread-message-files">
              {fileNames.map((path, index) => (
                <li key={`${index}:${path}`}>
                  {threadId ? (
                    <button
                      type="button"
                      className="thread-message-file"
                      onClick={() => dispatchThreadOpenFile(threadId, path)}
                    >
                      {path.split(/[\\/]/u).pop() ?? path}
                    </button>
                  ) : (
                    path.split(/[\\/]/u).pop() ?? path
                  )}
                </li>
              ))}
            </ul>
          ) : null}
          {mentions.length > 0 ? (
            <div className="thread-mention-pills">
              {mentions.map((mention, index) => (
                <span key={`${mention.start}-${index}`} className="thread-mention-pill">
                  {mentionPillLabel(mention)}
                </span>
              ))}
            </div>
          ) : null}
          {editing ? (
            <form
              className="thread-message-edit"
              data-testid="thread-message-edit"
              onSubmit={(event) => {
                event.preventDefault();
                if (!threadId || saving) return;
                setSaving(true);
                void product.threads.editMessage(threadId, {
                  operationId: row.id,
                  expectedRequestSequence: row.sourceSeqStart,
                  input: [{ type: 'text', text: draft, mentions: [], ...(references.length ? { references: relocatePromptReferences(row.text ?? '', references, draft) } : {}) }]
                }).then(() => setEditing(false)).finally(() => setSaving(false));
              }}
            >
              <textarea
                value={draft}
                aria-label="Edit message"
                autoFocus
                disabled={saving}
                rows={3}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    cancelEdit();
                    return;
                  }
                  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
              />
              <div className="thread-message-edit-actions">
                <button type="button" className="btn" disabled={saving} onClick={cancelEdit}>
                  Cancel
                </button>
                <button type="submit" className="btn primary" disabled={saving}>Save</button>
              </div>
            </form>
          ) : browserTitle ? (
            <div className="thread-timeline-work-header">
              <TimelineWorkGlyph name="Globe" />
              <span className="thread-timeline-title">{browserTitle}</span>
            </div>
          ) : text ? (
            row.role === 'assistant' ? (
              <div data-thread-annotation-prose="" data-message-id={row.id} data-source-seq-end={row.sourceSeqEnd}>
              {streamingSplit ? (
                <>
                  <PluginMarkdownDirectives
                    text={streamingSplit.settled}
                    threadId={threadId}
                    projectId={projectId}
                    messageId={row.id}
                    threadMentions
                    filePathHints={filePathHints}
                  />
                  <div className="thread-timeline-streaming-tail" data-testid="thread-streaming-tail">
                    <PluginMarkdownDirectives
                      streaming
                      text={streamingTail ?? streamingSplit.tail}
                      threadId={threadId}
                      projectId={projectId}
                      messageId={`${row.id}:tail`}
                      threadMentions
                      filePathHints={filePathHints}
                    />
                  </div>
                </>
              ) : (
                <PluginMarkdownDirectives
                  streaming={streaming}
                  text={visibleText}
                  threadId={threadId}
                  projectId={projectId}
                  messageId={row.id}
                  threadMentions
                  filePathHints={filePathHints}
                />
              )}
              </div>
            ) : (
              <div
                ref={collapsibleRef}
                className="thread-message-collapsible"
                data-collapsed={collapsible && !expanded ? 'true' : undefined}
                data-overflowing={showOverflowToggle && !expanded ? 'true' : undefined}
              >
                {references.length ? <ContextReferenceMessage text={row.text ?? ''} references={references} threadId={threadId} projectId={projectId} maxTextChars={expanded ? undefined : USER_MESSAGE_CHAR_CAP} /> : <MarkdownContent text={visibleText} breaks threadId={threadId} projectId={projectId} filePathHints={filePathHints} />}
              </div>
            )
          ) : null}
          {(threadId && previewPaths.length > 0 && !editing) || showOverflowToggle ? (
            <div className="thread-message-overflow-row">
              {threadId && previewPaths.length > 0 && !editing ? (
                previewPaths.map((path) => (
                  <ThreadOpenFilePreviewButton
                    key={path}
                    onClick={() => dispatchThreadOpenFile(threadId, path)}
                  />
                ))
              ) : null}
              {showOverflowToggle ? (
                <button
                  type="button"
                  className="thread-message-overflow"
                  data-testid="thread-message-overflow"
                  aria-expanded={expanded}
                  onClick={() => setExpanded((value) => !value)}
                >
                  {expanded ? 'Show less' : 'Show more'}
                </button>
              ) : null}
            </div>
          ) : null}
        </MobileMessagePreview>
      </div>
      {!inBotByline && actionBar}
      {lightbox ? (
        <ThreadImageLightbox
          src={lightbox.src}
          alt={lightbox.name}
          threadId={threadId}
          items={mergeLightboxItems(galleryItems, { src: lightbox.src, alt: lightbox.name })}
          onClose={() => setLightbox(null)}
        />
      ) : null}
      {row.role === 'user' && planExecution && planExecution.tasks.length > 0 ? (
        <PlanExecutionCard title={planExecution.title} tasks={planExecution.tasks} stateKey={planExecution.stateKey} />
      ) : null}
      {replies}
    </article>
    {isUserPrompt && !mobileUser && !editing && !header && !requestLabel && !forceExpanded && (
      <StickyPromptSummary text={text} attachments={imageRefs.length + fileNames.length} />
    )}
    </>
  );
});
