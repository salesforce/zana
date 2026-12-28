import { History, RefreshCw, Search, X } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { hasDesktopBridge } from '../../lib/app-surface.js';
import { useData } from '../../store.js';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { PopoverPicklist } from '../ui/PopoverPicklist.js';
import { HistoryWorkbench } from './HistoryWorkbench.js';
import type { HistoryFilters } from './useHistoryResults.js';
import './history.css';

export function HistoryPage() {
  const { projectId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const tab = params.get('tab') === 'cli' ? 'cli' : 'threads';
  const saved: HistoryFilters | undefined = location.state?.historyFilters;
  const filters: HistoryFilters = saved ? { ...saved, tab } : { projectId, tab, query: '', archived: 'all' };

  // Replace this entry so Back returns to the same search without stepping
  // through each keystroke. Keep conversation search text out of the URL.
  function update(next: Partial<HistoryFilters>) {
    const updated = { ...filters, ...next };
    if (updated.tab === 'cli') params.set('tab', 'cli');
    else params.delete('tab');
    void navigate({ pathname: location.pathname, search: params.toString(), hash: location.hash }, {
      replace: true, state: { ...location.state, historyFilters: updated }
    });
  }

  return <HistoryBrowser key={location.pathname} filters={filters} update={update} />;
}

export function HistoryBrowser({ filters, update }: {
  filters: HistoryFilters; update: (next: Partial<HistoryFilters>) => void;
}) {
  const projects = useData((s) => s.projects);
  const { projectId = '', tab, archived = 'all', query } = filters;
  const [draft, setDraft] = useState(query);
  const [revision, setRevision] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const submitSearch = useEffectEvent((query: string) => update({ query }));
  const unavailable = tab === 'cli' && !hasDesktopBridge();

  useEffect(() => {
    if (draft.trim() === query) return;
    const timer = setTimeout(() => submitSearch(draft.trim()), 200);
    return () => clearTimeout(timer);
  }, [draft, query]);

  return <section className="history-page" aria-label="Conversation history">
    <div className="history-header">
      <h1><History size={19} aria-hidden="true" />History</h1>
      <div className="history-tabs" role="group" aria-label="Conversation type">
        <button aria-pressed={tab === 'threads'} onClick={() => update({ tab: 'threads' })}>Threads</button>
        <button aria-pressed={tab === 'cli'} onClick={() => update({ tab: 'cli' })}>CLI Agents</button>
      </div>
      <button className="icon-btn" aria-label="Refresh history" title="Refresh history" disabled={unavailable}
        onClick={() => setRevision(n => n + 1)}><RefreshCw size={15} /></button>
    </div>
    <div className="history-toolbar">
      <div className="history-search">
        <Search size={15} aria-hidden="true" />
        <input ref={input} aria-label="Search conversation history" maxLength={200}
          placeholder={tab === 'threads' ? 'Search titles and messages…' : 'Search conversation titles…'}
          value={draft} onChange={event => setDraft(event.target.value)} />
        {draft && <button className="icon-btn" aria-label="Clear search" onClick={() => {
          setDraft(''); update({ query: '' }); input.current?.focus();
        }}><X size={14} /></button>}
      </div>
      <PopoverPicklist ariaLabel="History project" value={projectId} onChange={id => update({ projectId: id || undefined })}
        searchable={projects.length > 6}
        options={[{ value: '', label: 'All projects' }, ...projects.map(p => ({ value: p.id, label: p.name }))]} />
      {tab === 'threads' && <PopoverPicklist ariaLabel="Thread history status" value={archived}
        onChange={next => update({ archived: next as typeof archived })} searchable={false}
        options={[
          { value: 'all', label: 'All threads' },
          { value: 'active', label: 'Unarchived' },
          { value: 'archived', label: 'Archived' }
        ]} />}
    </div>
    {unavailable
      ? <p className="history-note">CLI Agent history is available in the desktop app on the machine where the conversations were saved.</p>
      : <HistoryWorkbench key={JSON.stringify([filters, revision])} {...filters} />}
  </section>;
}
