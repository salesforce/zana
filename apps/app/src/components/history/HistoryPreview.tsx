import { ArrowLeft } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ConversationTranscript } from '@zana-ai/zcc-domain/product';
import type { TimelineRow } from '@zana-ai/zcc-server-contract';
import { product } from '../../lib/product-client.js';
import { getAgentSessionRoutePath, getThreadRoutePath } from '../../lib/route-paths.js';
import { HistoryContext } from './HistoryContext.js';
import { HistoryMatch } from './HistoryMatch.js';
import type { HistoryEntry } from './HistoryWorkbench.js';
import { threadHistoryTranscript } from './thread-history-transcript.js';
import { errorText } from './useHistoryResults.js';

async function readTranscript(row: HistoryEntry['row'], snapshotId?: string): Promise<ConversationTranscript> {
  if ('historyId' in row) {
    if (row.supportsTranscript === false) {
      return { messages: [], truncated: false, unavailableReason: `Transcript previews are unavailable for this harness.${row.supportsExactResume ? ' Resume to read the conversation in its original harness.' : ''}` };
    }
    return product.history.transcript(snapshotId!, row.historyId);
  }
  const timeline = await product.threads.timeline(row.id, { segmentLimit: 20, includeNestedRows: 'true', summaryOnly: 'false' });
  return threadHistoryTranscript(timeline.rows as TimelineRow[], timeline.timelinePage?.hasOlderRows);
}

export function HistoryPreview({ entry, query, snapshotId, busy, setBusy, onBack }: {
  entry: HistoryEntry; query: string; snapshotId?: string;
  busy: boolean; setBusy: (value: boolean) => void; onBack?: () => void;
}) {
  const { row, archived } = entry;
  const [transcript, setTranscript] = useState<ConversationTranscript>();
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [retry, setRetry] = useState(0);
  const back = useRef<HTMLButtonElement>(null);
  const mounted = useRef(false);
  const navigate = useNavigate();
  const cli = 'historyId' in row;
  const canResume = cli && row.availability === 'available' && row.supportsExactResume !== false
    && (row.supportsTranscript === false || (transcript && !transcript.unavailableReason));

  useEffect(() => {
    mounted.current = true;
    back.current?.focus();
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setError('');
    void readTranscript(row, snapshotId).then(
      result => { if (!cancelled) setTranscript(result); },
      reason => { if (!cancelled) setError(errorText(reason)); }
    );
    return () => { cancelled = true; };
  }, [row, snapshotId, retry]);

  function open(path: string) {
    if (!mounted.current) return;
    navigate(path);
  }

  async function continueConversation() {
    setBusy(true);
    setActionError('');
    try {
      if (cli) {
        const result = await product.history.resume(snapshotId!, row.historyId);
        if (!result.ok) throw new Error(result.message);
        open(getAgentSessionRoutePath(result.value.id, result.value.projectId));
      } else {
        await product.threads.unarchive(row.id);
        open(getThreadRoutePath(row.id, row.projectId));
      }
    } catch (reason) {
      setActionError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  return <>
    <div className="history-transcript-heading">
      {onBack && <button className="btn" ref={back} onClick={onBack} disabled={busy}><ArrowLeft size={14} /> Results</button>}
      <h3>{entry.title}</h3>
      <div className="history-byline">
        <HistoryContext {...entry.context} />
        <span className="history-meta">{entry.day} {entry.time}{archived && ' · Archived'}</span>
      </div>
      <div className="history-preview-actions">
        {cli ? <button className="btn primary" disabled={busy || !canResume} onClick={continueConversation}>
          {busy ? 'Opening…' : 'Resume conversation'}
        </button> : <>
          {archived && <button className="btn primary" disabled={busy || !!row.unavailableReason}
            title={row.unavailableReason} onClick={continueConversation}>
            {busy ? 'Restoring…' : 'Restore conversation'}
          </button>}
          <button className={archived ? 'btn' : 'btn primary'} disabled={busy}
            onClick={() => open(getThreadRoutePath(row.id, row.projectId) + (row.matchingMessage ? `?message=${row.matchingMessage.sequence}` : ''))}>
            Open conversation
          </button>
        </>}
      </div>
      {actionError && <p role="alert">{actionError}</p>}
    </div>
    <div className="history-transcript-body" tabIndex={0} aria-label="Conversation messages">
      {row.unavailableReason && <p>{row.unavailableReason}{!cli && ' Saved history is still readable.'}</p>}
      {cli && row.supportsExactResume === false && <p>This harness does not support resuming this exact conversation.</p>}
      {error ? <div role="alert"><p>{error}</p><button className="btn" onClick={() => setRetry(n => n + 1)}>Retry preview</button></div>
        : !transcript && <p role="status">Loading transcript…</p>}
      {transcript?.unavailableReason && <p>{transcript.unavailableReason}</p>}
      {transcript?.messages.map((message, index) => <div className="history-message" data-role={message.role} key={index}>
        <strong>{message.role === 'user' ? 'You' : 'Assistant'}</strong>
        <div><HistoryMatch text={message.text} query={query} /></div>
      </div>)}
      {transcript?.truncated && <p>{cli ? 'This preview is shortened. Resume the conversation to open the provider’s saved history.'
        : 'This preview is shortened. Open the conversation to read the full history.'}</p>}
      {transcript && !transcript.messages.length && !transcript.unavailableReason && <p>No text messages were saved in this conversation.</p>}
    </div>
  </>;
}
