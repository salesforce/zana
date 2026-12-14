import type { Project } from '@zana-ai/zcc-domain/product';
import { useLayoutEffect, useRef } from 'react';
import { ThreadCommandComposer } from '../../ThreadCommandComposer.js';
import { ComposerDraftProvider } from '../../composer/ComposerDraft.js';
import { botDiscussionTitle } from '../../../lib/bot-discussion-title.js';

export type BotReplySource = { sourceSeq: number; text?: string; question?: string };
export type BotReplyDraftSource = BotReplySource & { text: string };

const SOURCE_PREVIEW_LIMIT = 160;

function botReplySourcePreview(text: string) {
  const singleLine = botDiscussionTitle(text);
  if (singleLine.length <= SOURCE_PREVIEW_LIMIT) return singleLine;
  const excerpt = Array.from(singleLine).slice(0, SOURCE_PREVIEW_LIMIT - 1).join('');
  return excerpt.trimEnd() + '…';
}

export function BotReplyDraft({ source, homeThreadId, project, initialText, prepare, onCreated, onSource }: {
  source: BotReplyDraftSource;
  homeThreadId: string;
  project?: Project;
  initialText?: string;
  prepare: () => Promise<string>;
  onCreated: (id: string) => void;
  onSource: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  // Opening this draft is an explicit focus transfer from the source message.
  // The editor takes focus once it mounts inside this region.
  useLayoutEffect(() => { panel.current?.focus({ preventScroll: true }); }, []);
  return <section ref={panel} className="bot-reply-draft" aria-label="Thread draft" tabIndex={-1}>
    <div className="bot-reply-source">
      <button type="button" onClick={onSource}>Jump to source message</button>
      <blockquote>{botReplySourcePreview(source.text)}</blockquote>
    </div>
    <div className="bot-reply-composer">
      <ComposerDraftProvider sessionKey={JSON.stringify(['bot-reply', homeThreadId, source.sourceSeq])}>
        <ThreadCommandComposer autoFocus project={project} initialText={initialText}
          draftReply={{ sourceThreadId: homeThreadId, sourceSeq: source.sourceSeq, prepare }} onCreated={onCreated} />
      </ComposerDraftProvider>
    </div>
  </section>;
}
