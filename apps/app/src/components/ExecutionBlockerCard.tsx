import { useEffect, useId, useRef, useState, type Ref } from 'react';
import type { ExecutionBoardProjection } from '@zana-ai/zcc-domain/product';
import { ArrowUp, ChevronUp, MessageSquareReply, Send } from 'lucide-react';
import { platformShortcut } from '../lib/platformShortcut.js';
import { AutoGrowTextarea, CommandComposer, ComposerToolbar } from './ui/CommandComposer.js';
import { formatAge } from '@/lib/squad-worker-visibility';

export type ExecutionBlocker = NonNullable<ExecutionBoardProjection['currentBlocker']>;
export type BlockerDeliveryState = NonNullable<ExecutionBlocker['delivery']>['state'];

interface Props {
  blocker: ExecutionBlocker;
  deliveryState?: BlockerDeliveryState;
  recorded: boolean;
  closed: boolean;
  timedOut: boolean;
  answer?: string;
  workTitle?: string;
  busy: boolean;
  sectionRef: Ref<HTMLElement>;
  onRespond: (answer: string) => void;
  onRetry: (deliveryId: string) => void;
}

const ANSWER_LIMIT = 16 * 1024;
const deliveryLabels = {
  PENDING: 'Pending delivery',
  LEASED: 'Awaiting worker acknowledgement',
  FAILED: 'Delivery failed',
  DELIVERED: 'Delivered'
};

export function ExecutionBlockerCard({
  blocker, deliveryState, recorded, closed, timedOut, answer, workTitle, busy, sectionRef, onRespond, onRetry
}: Props) {
  const questionId = useId();
  const limitId = useId();
  const replyRef = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const statusRef = useRef<HTMLSpanElement>(null);
  const focusReceipt = useRef(false);
  const [draft, setDraft] = useState('');
  const [revisedDeliveryId, setRevisedDeliveryId] = useState<string>();
  const { delivery } = blocker;
  const coordinator = blocker.audience === 'coordinator';
  const phase = deliveryState === 'DELIVERED' ? 'delivered'
    : recorded ? 'recorded'
    : closed ? 'closed'
    : deliveryState === 'FAILED' ? 'failed'
    : deliveryState === 'PENDING' || deliveryState === 'LEASED' ? 'queued'
    : coordinator ? 'coordinator' : 'open';
  const editingFailed = phase === 'failed' && !!delivery && expanded && delivery.id === revisedDeliveryId;
  const showForm = ((phase === 'open' && expanded) || editingFailed) && !coordinator;
  const message = draft.trim();
  const tooLarge = new TextEncoder().encode(message).byteLength > ANSWER_LIMIT;
  const statusLabel = {
    open: 'Needs your response', queued: 'Answer queued', failed: 'Delivery failed',
    delivered: 'Answer delivered', recorded: 'Answer recorded',
    closed: 'Squad run closed', coordinator: 'Coordinator deciding'
  }[phase];
  const hint = {
    open: undefined,
    queued: 'Waiting for the worker to acknowledge it.',
    failed: editingFailed ? undefined : 'The worker did not confirm receipt.',
    delivered: 'The worker acknowledged the answer.',
    recorded: 'The run recorded the answer.',
    closed: timedOut ? 'Timed out while waiting for this blocker.' : 'This question is retained in the run history.',
    coordinator: 'The Squad coordinator is handling this question.'
  }[phase];

  useEffect(() => {
    if (showForm || !focusReceipt.current) return;
    focusReceipt.current = false;
    statusRef.current?.focus({ preventScroll: true });
  }, [showForm]);
  const collapse = () => {
    setExpanded(false);
    requestAnimationFrame(() => replyRef.current?.focus());
  };

  return (
    <section ref={sectionRef} className="execution-blocker" data-phase={phase} aria-labelledby={questionId}>
      <header className="execution-blocker-heading">
        <div className="execution-blocker-top">
          <span ref={statusRef} tabIndex={-1} role={phase === 'failed' ? 'alert' : 'status'} className="execution-blocker-badge" data-phase={phase}>{statusLabel}</span>
          {phase === 'open' && blocker.waitingSince !== undefined && (
            <span className="execution-blocker-wait" data-testid="execution-blocker-wait">Waiting {formatAge(Date.now() - blocker.waitingSince)}</span>
          )}
        </div>
        <h4 id={questionId} className="execution-blocker-question">{blocker.question}</h4>
        {workTitle && <p className="execution-blocker-step">Work step · {workTitle}</p>}
        {(phase === 'open' || editingFailed) && !!blocker.options?.length && (
          <p className="execution-blocker-options"><strong>Suggested answers</strong> · <span>{blocker.options.join(' · ')}</span></p>
        )}
      </header>

      {phase === 'open' && !expanded ? (
        <div className="execution-blocker-body">
          <button ref={replyRef} type="button" disabled={busy} className="btn primary" onClick={() => setExpanded(true)}>
            <MessageSquareReply size={15} /> {draft.trim() ? 'Resume answer' : 'Answer'}
          </button>
        </div>
      ) : showForm ? (
        <form className="execution-blocker-body" onSubmit={(event) => {
          event.preventDefault();
          if (!message || tooLarge || busy) return;
          focusReceipt.current = true;
          onRespond(message);
        }}>
          <CommandComposer labelledBy={questionId}>
            <AutoGrowTextarea autoFocus aria-label="Your answer" disabled={busy}
              aria-describedby={tooLarge ? limitId : undefined}
              aria-invalid={tooLarge || undefined} value={draft}
              onChange={event => setDraft(event.target.value)}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  collapse();
                } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }}
              placeholder="Give the worker a decision, missing detail, or approval…"
            />
            <ComposerToolbar>
              <button className="icon-btn" aria-label="Collapse answer" title="Collapse answer" type="button" disabled={busy} onClick={collapse}><ChevronUp size={16} /></button>
              {tooLarge ? <span id={limitId} className="execution-blocker-limit" role="status">Your answer exceeds 16 KB.</span>
                : <span className="execution-follow-up-shortcut">{platformShortcut('⌘↵')}</span>}
              <button className="btn primary" type="submit" disabled={busy || !message || tooLarge}>Send answer <ArrowUp size={15} /></button>
            </ComposerToolbar>
          </CommandComposer>
        </form>
      ) : (
        <div className="execution-blocker-body">
          {answer && (
            <div className="execution-blocker-receipt"><small>Your answer</small><p>{answer}</p></div>
          )}
          <p className="execution-blocker-hint">{hint}</p>
          {phase === 'failed' && delivery && !coordinator && (
            <div className="execution-blocker-actions">
              <button ref={replyRef} type="button" className="btn" disabled={busy} onClick={() => {
                if (revisedDeliveryId !== delivery.id) setDraft(answer ?? '');
                setRevisedDeliveryId(delivery.id);
                setExpanded(true);
              }}>{revisedDeliveryId === delivery.id ? 'Resume answer' : 'Write a new answer'}</button>
              {delivery.retryEligible && <button type="button" className="btn primary" disabled={busy} onClick={() => onRetry(delivery.id)}>Retry delivery</button>}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export function ExecutionDeliveryDetails({ blocker }: { blocker: ExecutionBlocker }) {
  const { notice, delivery } = blocker;
  if (!notice && !delivery) return null;
  return (
    <details className="execution-run-card execution-run-disclosure execution-blocker-diagnostics">
      <summary><Send size={16} />Delivery details</summary>
      <dl>
        {notice && <>
          <dt>Inbox notice</dt><dd>{notice.status === 'ACKNOWLEDGED' ? 'Acknowledged' : 'Pending'}</dd>
          <dt>Inbox attempts</dt><dd>{notice.attempts}</dd>
          {notice.inboxItemId && <><dt>Inbox item</dt><dd><code>{notice.inboxItemId}</code></dd></>}
        </>}
        {delivery && <>
          <dt>Delivery status</dt><dd>{deliveryLabels[delivery.state]}</dd>
          <dt>Delivery attempts</dt><dd>{delivery.attempt} of {delivery.maxAttempts}</dd>
          {delivery.error && <><dt>Last error</dt><dd>{delivery.error}</dd></>}
        </>}
      </dl>
    </details>
  );
}
