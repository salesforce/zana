import { useEffect, useMemo, useRef, useState } from 'react';
import { Archive, MessagesSquare } from 'lucide-react';
import type { ConversationHistoryCoverage, ConversationHistoryRow, ThreadHistoryRow } from '@zana-ai/zcc-domain/product';
import { useIsCompactViewport } from '../../hooks/useIsCompactViewport.js';
import { useData } from '../../store.js';
import { HistoryContext } from './HistoryContext.js';
import { HistoryMatch } from './HistoryMatch.js';
import { HistoryPreview } from './HistoryPreview.js';
import { type HistoryFilters, useHistoryResults } from './useHistoryResults.js';

const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });

function describe(row: ThreadHistoryRow | ConversationHistoryRow, projects: Map<string, string>) {
  const cli = 'historyId' in row;
  const time = cli ? row.lastActiveAt : row.updatedAt;
  return {
    row, id: cli ? row.historyId : row.id,
    title: row.title || 'Untitled conversation',
    context: cli
      ? { harnessId: row.iconId || row.source, harnessName: row.sourceLabel, projectName: row.projectName }
      : { harnessId: row.providerId, harnessName: row.providerLabel, projectName: projects.get(row.projectId) },
    archived: !cli && row.archivedAt != null,
    snippet: cli ? undefined : row.matchingMessage?.text ?? row.preview,
    day: time == null ? 'Unknown date' : dayFormat.format(time),
    time: time == null ? '' : timeFormat.format(time)
  };
}
export type HistoryEntry = ReturnType<typeof describe>;

function HarnessSupport({ coverage }: { coverage: ConversationHistoryCoverage[] }) {
  return <>
    <details className="history-coverage">
      <summary>Harness support</summary>
      <p>Saved local conversations in registered projects. Remote CLI history is not available yet.</p>
      <ul>{coverage.map(entry => <li key={entry.source}>
        <strong>{entry.sourceLabel || entry.source}</strong> · {entry.state === 'unsupported' ? entry.description
          : `${entry.supportsTranscript ? 'Transcript preview' : 'No transcript preview'} · ${entry.supportsExactResume ? 'Exact resume' : 'Read only'}`}
      </li>)}</ul>
    </details>
    {coverage.filter(c => c.state === 'failed' || c.state === 'timed-out').map(c =>
      <p className="history-note" key={c.source}>{c.sourceLabel || c.source} history could not be loaded. Try refreshing.</p>)}
  </>;
}

export function HistoryWorkbench(filters: HistoryFilters) {
  const { tab, query } = filters;
  const { rows, snapshot, loading, ready, paging, error, loadMore, hasMore } = useHistoryResults(filters);
  const projects = useData(s => s.projects);
  const names = useMemo(() => new Map(projects.map(p => [p.id, p.name])), [projects]);
  const entries = useMemo(() => rows.map(row => describe(row, names)), [rows, names]);
  const [selection, setSelection] = useState<{ id: string; attempt: number }>();
  const [busy, setBusy] = useState(false);
  const workbench = useRef<HTMLDivElement>(null);
  const compactViewport = useIsCompactViewport();
  const [narrow, setNarrow] = useState(false);
  const compact = compactViewport || narrow;
  useEffect(() => {
    if (!workbench.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width <= 720));
    observer.observe(workbench.current);
    return () => observer.disconnect();
  }, []);
  const selected = entries.find(entry => entry.id === selection?.id);
  const previousButton = useRef<HTMLButtonElement | null>(null);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const dayLabel = (day: string) => day === dayFormat.format(today) ? 'Today'
    : day === dayFormat.format(yesterday) ? 'Yesterday' : day;

  useEffect(() => {
    if (!selected) previousButton.current?.focus();
  }, [selected]);

  return <div ref={workbench} className="history-workbench">
    <div className="history-results" aria-label={tab === 'threads' ? 'Thread history' : 'CLI Agent history'}
      hidden={compact && !!selected}>
      {!!snapshot?.coverage.length && <HarnessSupport coverage={snapshot.coverage} />}
      {error && <p role="alert" className="history-note">{error}</p>}
      {loading && <p role="status" className="history-note">{tab === 'threads' ? 'Loading history…' : 'Loading saved conversations…'}</p>}
      {ready && !entries.length && <p className="history-note" role="status">{tab === 'threads'
        ? 'No conversations match these filters.' : 'No saved conversations match these filters.'}</p>}
      {entries.map((entry, index) => <article className="history-row" key={entry.id}>
        {!query && entry.day !== entries[index - 1]?.day && <h4>{dayLabel(entry.day)}</h4>}
        <button className="history-open" disabled={!ready || busy} aria-pressed={selected?.id === entry.id}
          onClick={event => {
            previousButton.current = event.currentTarget;
            setSelection({ id: entry.id, attempt: (selection?.attempt ?? 0) + 1 });
          }}
          onKeyDown={event => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            event.preventDefault();
            const article = event.currentTarget.parentElement!;
            const sibling = event.key === 'ArrowDown' ? article.nextElementSibling : article.previousElementSibling;
            const button = sibling?.querySelector<HTMLButtonElement>('.history-open');
            button?.focus();
            button?.click();
          }}>
          <span className="history-title">
            <strong title={entry.title}><HistoryMatch text={entry.title} query={query} /></strong>
            <span className="history-meta">{query ? dayLabel(entry.day) : entry.time}</span>
          </span>
          {entry.snippet && <span className="history-snippet"><HistoryMatch text={entry.snippet} query={query} /></span>}
          <span className="history-byline">
            <HistoryContext {...entry.context} />
            {entry.archived && <span className="history-archived"><Archive size={12} aria-hidden="true" />Archived</span>}
          </span>
          {entry.row.unavailableReason && <span className="history-meta">{entry.row.unavailableReason}</span>}
        </button>
      </article>)}
      {hasMore && <button className="btn history-more" disabled={paging || busy} onClick={loadMore}>
        {paging ? 'Loading…' : 'Load more'}
      </button>}
    </div>
    {(!compact || selected) && <section className={selected ? 'history-transcript' : 'history-transcript history-empty-preview'} aria-label="Saved conversation">
      {selected ? <HistoryPreview key={selection?.attempt} entry={selected} query={query}
      snapshotId={snapshot?.snapshotId} busy={busy} setBusy={setBusy}
      onBack={compact ? () => setSelection(undefined) : undefined} />
      : <>
        <MessagesSquare size={30} strokeWidth={1.4} aria-hidden="true" />
        <p>Select a conversation to read it before continuing.</p>
      </>}
    </section>}
  </div>;
}
