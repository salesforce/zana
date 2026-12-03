import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';
import { paneName, tabName, type Overview, type Pane, type PaneLayout } from './workbench-client';
import { Glyph } from './workbench-icons';
import { styleTerminalOutput, watchTerminalAppearance } from './terminal-appearance';

export function Output({ text, error, label, onSelect, live }: { text?: string; error?: string; label: string; onSelect?: (value: string) => void; live?: boolean }) {
  const surface = useRef<HTMLDivElement>(null);
  const pre = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    const element = surface.current!;
    return watchTerminalAppearance(element.ownerDocument, (size, theme) => styleTerminalOutput(element, size, theme));
  }, []);
  const atBottom = useRef(true);
  useEffect(() => {
    if (live && atBottom.current && pre.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [text, live]);
  function selection() {
    const selected = pre.current?.ownerDocument.getSelection();
    onSelect?.(selected?.anchorNode && selected.focusNode && pre.current?.contains(selected.anchorNode) && pre.current.contains(selected.focusNode) ? selected.toString() : '');
  }
  return <div className="terminal-content" ref={surface}>
    {error ? <p role="alert" className="loading">{error}</p> : <pre tabIndex={0} ref={pre} aria-label={label + ' terminal output'}
      onPointerUp={selection} onKeyUp={selection} onScroll={event => { const element = event.currentTarget; atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 8; }}>
      {text === undefined ? 'Reading pane…' : text.trim() ? text.trimEnd().split('\n').map((line, index) =>
        <span className="terminal-line" key={index}>{line || '\u00a0'}</span>) : 'This pane has no output yet.'}
    </pre>}
  </div>;
}

function LayoutMap({ layout, panes, selected, onSelect }: { layout: PaneLayout; panes: Pane[]; selected: string; onSelect: (id: string) => void }) {
  if (layout.panes.length < 2 || layout.area.width <= 0 || layout.area.height <= 0) return null;
  return <div className="pane-map" role="group" aria-label="Tab layout">
    {layout.panes.map(rect => {
      const pane = panes.find(item => item.id === rect.id);
      if (!pane || rect.width <= 0 || rect.height <= 0) return null;
      return <button key={pane.id} type="button" aria-label={'Preview ' + paneName(pane)} aria-pressed={pane.id === selected}
        title={paneName(pane)} onClick={() => onSelect(pane.id)} style={{
          insetInlineStart: (rect.x - layout.area.x) / layout.area.width * 100 + '%', top: (rect.y - layout.area.y) / layout.area.height * 100 + '%',
          width: rect.width / layout.area.width * 100 + '%', height: rect.height / layout.area.height * 100 + '%' }}>
        <span>{paneName(pane)}</span>
      </button>;
    })}
  </div>;
}

function status(pane: Pane) {
  const value = pane.status?.trim().toLowerCase();
  return value && value !== 'unknown' ? value[0].toUpperCase() + value.slice(1) : '';
}

export function PaneBrowser({ data, selectedId, onSelect, text, error, onTextSelection, onOpen, onFollow, onChat, disabled, addressed }: {
  data: Overview; selectedId?: string; onSelect: (id: string | undefined) => void; text?: string; error?: string; disabled: boolean;
  onTextSelection: (value: string) => void; onOpen: (pane: Pane) => void; onFollow: (pane: Pane) => void; onChat: (pane: Pane) => void; addressed?: string;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const pane = data.panes.find(item => item.id === selectedId);
  const workspace = data.workspaces.find(item => item.id === pane?.workspaceId);
  const tab = data.tabs.find(item => item.id === pane?.tabId);
  const layout = data.layouts?.find(item => item.tabId === pane?.tabId);
  const visible = data.panes.filter(item => {
    const workspace = data.workspaces.find(w => w.id === item.workspaceId);
    const tab = data.tabs.find(t => t.id === item.tabId);
    return (!filter || status(item) === filter) && [paneName(item), item.owner || 'Shell', workspace?.label || workspace?.id, tabName(tab)].join(' ').toLowerCase().includes(query.trim().toLowerCase());
  });
  // Keep the detail tied to the visible search result. An addressed pane closing must never select a neighbor.
  const first = visible[0]?.id;
  const hidden = !visible.some(item => item.id === selectedId);
  useEffect(() => { if (!addressed && hidden && first !== selectedId) onSelect(first); }, [first, hidden, selectedId, addressed, onSelect]);
  const show = !!pane && !hidden;
  const statuses = Array.from(new Set(data.panes.map(status).filter(Boolean).concat(filter ? [filter] : []))).sort();
  return <div className="browser" data-empty={!visible.length}>
    <aside className="browser-list" aria-label="Panes">
      <div className={'list-tools' + (filter ? ' filter-active' : '')}>
        <label className="search-field"><Glyph name="search" /><input type="search" aria-label="Find a pane" placeholder="Find a pane…" value={query} ref={search}
          onChange={event => setQuery(event.target.value)} /></label>
        <PopoverPicklist ariaLabel="Filter by status" value={filter} options={[{ value: '', label: 'All statuses', compactLabel: 'Status' }, ...statuses.map(value => ({ value, label: value }))]}
          onChange={setFilter} searchable={false} minWidth={150} triggerIcon={<Glyph name="filter" />} triggerClassName="status-filter" />
      </div>
      <div className="list-scroll">{data.workspaces.map(group => {
        const rows = visible.filter(item => item.workspaceId === group.id);
        return rows.length > 0 && <div className="pane-group" role="group" key={group.id} aria-label={group.label || group.id}>
          <h3 className="group-heading">{group.label || group.id}</h3>
          {rows.map(item => <button className="pane-row" key={item.id} type="button" aria-pressed={item.id === selectedId} onClick={() => onSelect(item.id)}>
            <span className="row-copy"><strong>{paneName(item)}</strong><small>{tabName(data.tabs.find(t => t.id === item.tabId))}{item.owner && ' · ' + item.owner}</small></span>
            {status(item) && <span className="pane-state" data-state={status(item)}>{status(item)}</span>}
          </button>)}
        </div>;
      })}</div>
    </aside>
    {show ? <section className="pane-detail" aria-label="Selected pane">
      <header className="inspector-head">
        <div><h3>{paneName(pane)}</h3><p>{workspace?.label || workspace?.id} / {tabName(tab)}</p></div>
        <div className="detail-actions">
          <button type="button" aria-label="Follow pane" title="Follow pane" disabled={disabled} onClick={() => onFollow(pane)}><Glyph name="follow" /></button>
          <button type="button" aria-label="Use in chat" title="Use in chat" disabled={disabled} onClick={() => onChat(pane)}><Glyph name="chat" /></button>
          <button type="button" className="open-pane" disabled={disabled} onClick={() => onOpen(pane)}>Open pane<Glyph name="arrow" /></button>
        </div>
      </header>
      {layout && <LayoutMap layout={layout} panes={data.panes} selected={pane.id} onSelect={onSelect} />}
      <Output key={pane.id} label={paneName(pane)} text={text} error={error} onSelect={onTextSelection} />
    </section> : <div className="empty-state"><p role="status">{addressed && !pane ? 'This pane is no longer available.' : query || filter ? 'No panes match your filters.' : 'No panes are open.'}</p>
      {(query || filter) && <button type="button" className="empty-action" onClick={() => { setQuery(''); setFilter(''); search.current?.focus(); }}>Clear filters</button>}
    </div>}
  </div>;
}
