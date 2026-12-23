import { useEffect, useRef, useState, type ReactNode } from 'react';
import { product } from '../../../lib/product-client.js';
import { apiJson } from '../../../lib/fetch-with-app-surface.js';
import { PeerMessageSource } from './PeerMessageSource.js';

interface ReviewItem { id: string; text: string; updatedAt: number; status: string; from: string; senderThreadId: string | null; to: string; recipientKind: string }
interface ReviewList { items: ReviewItem[]; enabled: boolean; paused: boolean }

// A paused queue only ever concerns a thread recipient; CLI agents are delivered directly.
const deliverLabel = (item: ReviewItem, paused: boolean) => item.recipientKind === 'cli-agent' ? 'Deliver to CLI Agent' : paused ? 'Resume and deliver' : 'Review and deliver…';

const sourceOf = (item: ReviewItem) => ({ label: item.from, kind: item.senderThreadId ? 'thread' : 'cli-agent', text: item.text,
  href: item.senderThreadId ? `/threads/${encodeURIComponent(item.senderThreadId)}` : null }) as const;

/** Source, heading, CLI Agent recipient line and message text shared by the pending and expanded approved cards. */
function PeerMessageBody({ item, heading, children }: { item: ReviewItem; heading: ReactNode; children?: ReactNode }) {
  return <>
    <PeerMessageSource peer={sourceOf(item)} />
    {heading}
    {item.recipientKind === 'cli-agent' && <p>To {item.to} · CLI Agent</p>}
    <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 260, overflow: 'auto', font: 'inherit' }}>{item.text}</pre>
    {children}
  </>;
}

/** An approved message only waits for delivery, so it starts as one line; Expand shows the full text. */
const LINE_BREAK = /\r?\n/u;

function ApprovedPeerMessage({ item }: { item: ReviewItem }) {
  const [open, setOpen] = useState(false);
  const firstLine = item.text.split(LINE_BREAK).find(line => line.trim()) ?? '';
  const toggle = <button type="button" className="settings-btn" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? 'Collapse' : 'Expand'}</button>;
  if (!open) return <article data-testid="thread-peer-approved" style={{ padding: '8px 12px', borderBottom: '1px solid var(--border)', display: 'flex', gap: 8, alignItems: 'center', minWidth: 0 }}>
    <strong style={{ whiteSpace: 'nowrap' }}>Reviewed · waiting for delivery</strong>
    <span style={{ fontSize: 12, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>from {item.from}</span>
    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12, color: 'var(--text-muted)' }}>{firstLine}</span>
    {toggle}
  </article>;
  return <article data-testid="thread-peer-approved" style={{ padding: 12, borderBottom: '1px solid var(--border)' }}>
    <PeerMessageBody item={item} heading={<div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><strong style={{ flex: 1 }}>Reviewed · waiting for delivery</strong>{toggle}</div>}>
      <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>The recipient will receive this after its current turn.</p>
    </PeerMessageBody>
  </article>;
}

export function PeerMessageReviews({ threadId, active = true }: { threadId: string; active?: boolean }) {
  const [view, setView] = useState<ReviewList & { threadId: string } | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => { setError(null); }, [threadId]);
  useEffect(() => {
    if (!active) return;
    let disposed = false;
    let cancelRead: (() => void) | undefined;
    let pending: Promise<void> | undefined;
    let queued: Promise<void> | undefined;
    // A decision or update arriving during a read needs a newer snapshot. Share
    // the follow-up so a burst of thread updates does not fan out into requests.
    const load = (): Promise<void> => {
      if (disposed) return Promise.resolve();
      if (pending) {
        queued ??= pending.then(() => { queued = undefined; return load(); });
        return queued;
      }
      const request = new AbortController();
      const timeout = setTimeout(() => request.abort(), 10_000);
      cancelRead = () => { clearTimeout(timeout); request.abort(); };
      pending = apiJson<ReviewList>(`/threads/${encodeURIComponent(threadId)}/peer-messages`, { signal: request.signal })
        .then(value => { if (!request.signal.aborted) setView({ ...value, threadId }); })
        .catch(() => { /* Retain the last known reviews until the next read. */ })
        .finally(() => { clearTimeout(timeout); cancelRead = undefined; pending = undefined; });
      return pending;
    };
    refresh.current = load;
    void load();
    const stop = product.threads.onUpdated((value) => { if (value && typeof value === 'object' && 'id' in value && value.id === threadId) void load(); });
    // Config changes can invalidate consent without a thread event.
    const timer = setInterval(() => { if (!pending) void load(); }, 5000);
    return () => {
      refresh.current = null;
      disposed = true;
      cancelRead?.();
      stop();
      clearInterval(timer);
    };
  }, [active, threadId]);
  if (view?.threadId !== threadId || !view.items.length) return null;
  const decide = async (item: ReviewItem, deliver: boolean) => {
    setWorking(item.id); setError(null);
    try {
      if (deliver) await product.threads.sendNextTurn(threadId, item.id);
      else await apiJson(`/threads/${encodeURIComponent(threadId)}/peer-messages/${encodeURIComponent(item.id)}`, {
        method: 'DELETE', body: JSON.stringify({ expectedUpdatedAt: item.updatedAt })
      });
    } catch (err) { setError(err instanceof Error ? err.message : 'Peer review failed'); }
    finally { await refresh.current?.(); setWorking(null); }
  };
  return <section aria-label="Peer messages awaiting review" className="thread-queued-ghosts" data-testid="thread-peer-reviews">
    {view.items.map(item => item.status === 'approved' ? <ApprovedPeerMessage key={item.id} item={item} /> : <article key={item.id} style={{ padding: 12, borderBottom: '1px solid var(--border)' }}>
      <PeerMessageBody item={item} heading={<strong>Peer message awaiting your review</strong>}>
        <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>Not sent to the recipient. Delivery can start work using its existing tools and permissions.</p>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="settings-btn" disabled={!!working || !view.enabled} onClick={() => void decide(item, true)}>{deliverLabel(item, view.paused)}</button>
          <button className="settings-btn" disabled={!!working} onClick={() => void decide(item, false)}>Discard</button>
          {view.paused && item.recipientKind === 'thread' && <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>This thread was stopped. Delivering resumes it, and the message starts work with its tools and permissions.</span>}
        </div>
      </PeerMessageBody>
    </article>)}
    {!view.enabled && <p>Thread communication is off in Experimental settings. Pending messages remain held.</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
