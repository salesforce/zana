import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ChevronRight, CircleGauge, Home, MessagesSquare, RefreshCw, Timer, FileText } from 'lucide-react';
import { useRpc } from '@zana-ai/zcc-plugin-sdk/app';
import { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';
import { Section } from './BotSection.js';
import { LastSync, ServicePanel, type Autonomy } from './BotAutonomy.js';

type Source = 'desktop' | 'owner';
const kinds = { home: 'Home', topic: 'Topic', job: 'Job', routine: 'Routine', record: 'Record' };
const icons = { home: Home, topic: MessagesSquare, job: CircleGauge, routine: Timer, record: FileText };
type Thread = {
  threadId: string; title: string; kind: keyof typeof kinds; status: string; archived: boolean; at: number;
};
type Message = { seq: number; role: string; text: string };
type Page<T> = { rows: T[]; cached?: boolean; syncedAt?: number; nextCursor?: string | null; nextBeforeSeq?: number | null };
type Query = { bot: string; source: Source; visible: boolean; revision: number };

export const monitorCss = `
.bt-owner, .bt-monitor { overflow-wrap: anywhere; }
.bt-owner p { margin: 6px 0 0; }
.bt-owner-actions, .bt-monitor-tools { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.bt-owner-actions { margin-top: 12px; }
.bt-owner-actions .bt-btn, .bt-monitor .bt-btn { white-space: normal; }
.bt-owner-command { display: block; margin-top: 6px; padding: 6px 8px; font-size: 12px; background: var(--bg-base); border-radius: 5px; }
.bt-monitor-tools { margin: 18px 0 0; }
.bt-monitor-tools input[type=search] { flex: 1 1 135px; min-width: 0; min-height: 34px; padding: 6px 10px; border-radius: 6px;
  font: inherit; color: var(--text-primary); background: var(--bg-base); border: 1px solid var(--border); }
.bt-monitor-tools .bt-picker { flex: 0 1 148px; min-width: 0; max-width: 100%; }
.bt-monitor .bt-row { gap: 10px; }
.bt-monitor .bt-row[aria-expanded=true] { background: var(--bg-hover); }
.bt-monitor .bt-row > svg { flex: none; color: var(--text-muted); }
.bt-monitor .bt-row .bt-summary { display: flex; gap: 2px 12px; flex-wrap: wrap; justify-content: space-between; align-items: baseline; }
.bt-monitor .bt-summary > span { min-width: 0; }
.bt-monitor .bt-transcript { padding: 8px 16px 12px; border-top: 1px solid var(--border); background: var(--bg-base); }
.bt-monitor .bt-transcript p { margin: 4px 0 12px; white-space: pre-wrap; }
.bt-monitor .bt-transcript .bt-empty-line { padding: 5px 0; }
.bt-monitor .bt-transcript .bt-sub { margin-top: 4px; }
.bt-monitor textarea { box-sizing: border-box; margin-top: 8px; width: 100%; resize: vertical; }
.bt-monitor .bt-more { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 8px; }
@container bot-page (max-width: 360px) {
  .bt-monitor-tools .bt-picker, .bt-monitor-tools input[type=search] { flex-basis: 100%; }
  .bt-monitor .bt-row { padding: 10px; gap: 7px; }
}
`;

/** Keys are scoped to the selected bot, owner, source and thread by the caller. */
function useHistory<T extends Thread | Message>({ bot, source, visible, revision }: Query, threadId?: string) {
  const rpc = useRpc();
  const [page, setPage] = useState<Page<T>>();
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const sequence = useRef(0);
  const load = useCallback(async (cursor?: number | string) => {
    const request = ++sequence.current;
    setBusy(true);
    try {
      const result = await rpc.call(threadId ? 'monitorThread' : 'monitorThreads', {
        bot, source, limit: threadId ? 30 : 20, ...(threadId && { threadId }),
        ...(cursor !== undefined && (threadId ? { beforeSeq: cursor } : { cursor }))
      }) as Page<T>;
      if (request !== sequence.current) return;
      if (!Array.isArray(result?.rows) || result.rows.some(row => !row || (threadId
        ? !('seq' in row) || !Number.isSafeInteger(row.seq) || typeof row.role !== 'string' || typeof row.text !== 'string'
        : !('threadId' in row) || typeof row.threadId !== 'string' || typeof row.title !== 'string' ||
          !Object.hasOwn(kinds, row.kind) || typeof row.status !== 'string' || !Number.isFinite(row.at)))) {
        throw new Error('Invalid monitor response');
      }
      setPage(previous => {
        // Bound the visible window even when a long transcript is paged repeatedly.
        if (!previous || cursor === undefined || previous.rows.length >= 200) return result;
        const rows = new Map<string | number, T>();
        for (const row of [...previous.rows, ...result.rows]) rows.set('seq' in row ? row.seq : row.threadId, row);
        return { ...result, cached: previous.cached || result.cached, rows: [...rows.values()] };
      });
      setError(false);
      setMore(cursor !== undefined);
    } catch {
      if (request === sequence.current) setError(true);
    } finally {
      if (request === sequence.current) setBusy(false);
    }
  }, [bot, rpc, source, threadId]);
  useEffect(() => {
    if (!visible) return;
    void load();
    return () => { sequence.current++; };
  }, [load, visible, revision]);
  useEffect(() => {
    // Never replace an expanded history page while someone is reading it.
    if (!visible || more || busy || error || !page) return;
    const timer = setTimeout(() => void load(), 15_000);
    return () => clearTimeout(timer);
  }, [visible, page, more, busy, error, load]);
  const next = threadId ? page?.nextBeforeSeq : page?.nextCursor;
  const warning = <>
    {error && <div className="bt-empty-line" role="alert">Couldn’t refresh {threadId ? 'messages' : 'threads'}. {page && 'Showing the last saved copy. '}
      <button className="bt-btn is-sm" type="button" disabled={busy} onClick={() => void load()}>Retry</button>
    </div>}
    {page?.cached && <div className="bt-empty-line">Saved copy · Read only<LastSync at={page.syncedAt} /></div>}
    {!page && busy && <div className="bt-empty-line" role="status">Loading {threadId ? 'messages' : 'threads'}…</div>}
  </>;
  const pager = (next != null || more) && <div className="bt-more bt-inset">
    {next != null && <button type="button" className="bt-btn is-sm" disabled={busy} onClick={() => void load(next)}>
      {page && page.rows.length >= 200 ? 'Next page' : threadId ? 'Load older messages' : 'Load more threads'}
    </button>}
    {more && <button type="button" className="bt-btn is-ghost is-sm" disabled={busy} onClick={() => void load()}>Show latest</button>}
  </div>;
  return { page, warning, pager, busy, load };
}

function Transcript({ thread, query }: { thread: Thread; query: Query }) {
  const { page, warning, pager } = useHistory<Message>(query, thread.threadId);
  return <div className="bt-transcript" role="region" aria-label={thread.title + ' · Read only'}>
    {warning}
    {['error', 'interrupted', 'failed', 'unconfirmed'].includes(thread.status) &&
      <p>Review the last messages and any changes before deciding whether to retry. No work is replayed here.</p>}
    {pager}
    {page?.rows.length === 0 && <p className="bt-empty-line">No saved messages in this thread.</p>}
    {page && [...page.rows].sort((a, b) => a.seq - b.seq).map(row => <div key={row.seq}>
      <strong className="bt-sub">{row.role}</strong><p>{row.text}</p>
    </div>)}
    <span className="bt-sub">Read only · {thread.threadId}</span>
  </div>;
}

function History({ query, filter, search }: { query: Query; filter: string; search: string }) {
  const { page, warning, pager, busy, load } = useHistory<Thread>(query);
  const [opened, setOpened] = useState<string>();
  const prefix = useId();
  const title = query.source === 'owner' ? 'Remote threads and runs' : 'Zana conversations and runs';
  const needle = search.trim().toLocaleLowerCase();
  const shown = page?.rows.filter(row => (filter === 'all' || row.kind === filter)
    && [row.title, row.status, row.threadId].some(text => text.toLocaleLowerCase().includes(needle)));
  return <Section label={title} action={
    <button type="button" className="bt-btn is-ghost is-sm" aria-label={'Refresh ' + title} disabled={busy}
      onClick={() => void load()}><RefreshCw size={14} aria-hidden="true" />Refresh</button>
  }>
    {warning}
    {shown?.length === 0 && <p className="bt-empty-line">{page?.rows.length ? 'No matches in the loaded threads.' : 'No retained threads yet.'}</p>}
    {shown?.map((thread, index) => {
      const expanded = opened === thread.threadId;
      const Icon = icons[thread.kind] ?? MessagesSquare;
      const detailId = prefix + '-thread-' + index;
      return <div key={thread.threadId}>
        <button type="button" className="bt-row" aria-expanded={expanded} aria-controls={detailId}
          onClick={() => setOpened(expanded ? undefined : thread.threadId)}>
          <Icon size={16} aria-hidden="true" />
          <span className="bt-grow">
            <span className="bt-summary"><span className="bt-row-title">{thread.title}</span><span className="bt-sub">{thread.status}</span></span>
            <span className="bt-sub">{kinds[thread.kind]}{thread.archived ? ' · Archived' : ''} · {new Date(thread.at).toLocaleString()}</span>
          </span>
          <ChevronRight aria-hidden="true" size={15} style={{ transform: expanded ? 'rotate(90deg)' : undefined }} />
        </button>
        <div id={detailId} hidden={!expanded}>{expanded && <Transcript thread={thread} query={query} />}</div>
      </div>;
    })}
    {pager}
  </Section>;
}

function RemoteAssignment({ bot, state, visible, submitted, reset, sent }: {
  bot: string; state: Autonomy; visible: boolean; submitted: boolean; reset(): void; sent(): void;
}) {
  const rpc = useRpc();
  const { binding, control, refresh } = state;
  const enabled = state.ready && !state.busy && visible;
  const pending = state.snapshot?.pendingTask;
  const [draft, setDraft] = useState('');
  const [localRetry, setLocalRetry] = useState<{ message: string; requestId: string }>();
  const [reviewed, setReviewed] = useState<{ binding: string; requestId: string }>();
  const [running, setRunning] = useState(false);
  const inFlight = useRef(false);
  // The saved message may be a redacted preview. The owner resolves the
  // original input from this request ID. Never substitute an editable draft.
  const retry = pending ?? localRetry;
  const message = retry?.message ?? draft;
  const reviewing = !!reviewed && !!pending && reviewed.binding === binding && reviewed.requestId === pending.requestId && enabled;
  useEffect(() => setReviewed(undefined), [binding, pending?.requestId, pending?.message, visible]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!enabled || !binding || reviewing || inFlight.current || !message.trim()) return;
    const request = retry ? { message: retry.message, requestId: retry.requestId }
      : { message: draft.trim(), requestId: crypto.randomUUID() };
    inFlight.current = true;
    setRunning(true);
    reset();
    try {
      const result = await rpc.call('desktop.autonomyTask', { bot, binding, ...request }) as { threadId?: unknown };
      if (typeof result?.threadId !== 'string' || !result.threadId) throw new Error('Unconfirmed remote assignment');
      setDraft('');
      setLocalRetry(undefined);
      sent();
      if (pending) await refresh();
    } catch {
      // The server may have saved a receipt even if the reply did not arrive.
      // Fetch its updated binding before allowing a retry.
      setLocalRetry(request);
      await refresh();
    } finally {
      inFlight.current = false;
      setRunning(false);
    }
  }
  return <Section label="Remote assignments">
    <form className="bt-inset" onSubmit={event => void submit(event)} aria-label="Remote assignment">
      <label>Independent task<span className="bt-sub">Runs on this Project’s remote machine and can continue when you close Zana.</span>
        <textarea rows={2} aria-label="Independent task" maxLength={4000} value={message} disabled={!enabled || running || !!retry}
          onChange={event => { setDraft(event.target.value); reset(); }} placeholder="Check the latest build and report failures" />
      </label>
      {!enabled && <p className="bt-sub">Reconnect to the running service before sending work.</p>}
      {retry && !running && <p role="alert" className="bt-sub">Delivery unconfirmed. Check the remote threads first. Retrying uses the same request ID.</p>}
      {pending && <p className="bt-sub">Sensitive text may be hidden here. Retrying uses the original saved message.</p>}
      {submitted && !retry && <p role="status" className="bt-sub">Assignment accepted. Follow its progress in Remote threads and runs.</p>}
      {reviewing ? <div role="group" aria-label="Confirm clearing assignment request">
        <p>Check the remote threads for this assignment first. Clearing its saved request starts no work and leaves any existing run intact. Sending it again as a new task could repeat the work.</p>
        <div className="bt-owner-actions">
          <button type="button" className="bt-btn" autoFocus onClick={() => setReviewed(undefined)}>Cancel</button>
          <button type="button" className="bt-btn is-primary" onClick={() => {
            setReviewed(undefined);
            void control('clearTask', reviewed.binding);
          }}>Clear reviewed assignment</button>
        </div>
      </div> : <div className="bt-owner-actions">
        <button type="submit" className="bt-btn is-primary" disabled={!enabled || running || !message.trim()}>
          {running ? 'Sending…' : retry ? 'Retry assignment' : 'Send assignment'}</button>
        {pending && <button type="button" className="bt-btn" disabled={!enabled || running}
          onClick={() => binding && setReviewed({ binding, requestId: pending.requestId })}>Review unconfirmed assignment</button>}
        {!pending && localRetry && <button type="button" className="bt-btn" disabled={running}
          onClick={() => { setDraft(''); setLocalRetry(undefined); }}>Clear draft</button>}
      </div>}
    </form>
  </Section>;
}

export function BotMonitor({ bot, visible, state, machine }: { bot: string; visible: boolean; state: Autonomy; machine?: string }) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [revision, setRevision] = useState(0);
  // A successful retry rotates the binding and remounts the draft. Keep its
  // acknowledgement on the target-scoped monitor instead.
  const [submitted, setSubmitted] = useState(false);
  const id = state.snapshot?.ownerId ?? state.link?.ownerId;
  const query = { bot, visible, revision: state.revision };
  return <div className="bt-monitor">
    {visible && <ServicePanel state={state} machine={machine} />}
    {state.phase && <RemoteAssignment key={JSON.stringify([id, state.draftKey, state.snapshot?.pendingTask?.requestId])}
      bot={bot} state={state} visible={visible} submitted={submitted} reset={() => setSubmitted(false)}
      sent={() => { setSubmitted(true); setRevision(value => value + 1); setFilter('all'); setSearch(''); }} />}
    <div className="bt-monitor-tools settings-field" role="search" aria-label="Filter threads and runs">
      <input type="search" aria-label="Search loaded threads" placeholder="Search loaded threads" value={search}
        onChange={event => setSearch(event.target.value)} />
      <PopoverPicklist ariaLabel="Thread type" className="bt-picker" value={filter}
        options={[{ value: 'all', label: 'All types' }, ...Object.entries(kinds).map(([value, label]) => ({ value, label }))]}
        onChange={setFilter} />
    </div>
    {state.phase && <History key={'owner-' + id} query={{ ...query, source: 'owner', revision: revision + state.revision }} filter={filter} search={search} />}
    <History query={{ ...query, source: 'desktop' }} filter={filter} search={search} />
  </div>;
}
