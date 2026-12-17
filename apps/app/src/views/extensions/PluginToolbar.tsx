import { useId, useRef, useState, type ReactNode } from 'react';
import { ArrowDownAZ, ArrowUpAZ, ListFilter, Search, X } from 'lucide-react';

export interface PluginSearch {
  query: string;
  setQuery: (value: string) => void;
}

export function PluginToolbar<T extends string>({
  query, setQuery, browse = false, options, value, onChange, sortDir, setSortDir,
  filterCount, onReset, children, resultCount
}: PluginSearch & {
  browse?: boolean;
  options: { id: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  sortDir: 'asc' | 'desc';
  setSortDir: (value: 'asc' | 'desc') => void;
  filterCount: number;
  resultCount?: string;
  onReset: () => void;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const filterId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  return <div className="ext-installed-toolbar" onKeyDown={event => {
    if (expanded && event.key === 'Escape' && !event.defaultPrevented) {
      setExpanded(false);
      trigger.current?.focus();
    }
  }}>
    <div className="ext-market-search">
      <Search size={15} className="ext-market-search-icon" aria-hidden="true" />
      <input ref={input} type={browse ? 'text' : 'search'} className="ext-market-search-input" placeholder="Search plugins…"
        aria-label={browse ? 'Search plugins' : 'Search installed plugins'} value={query} onChange={e => setQuery(e.target.value)} />
      {resultCount && <span className="ext-market-search-count" aria-live="polite">{resultCount}</span>}
      {query && <button type="button" className="icon-btn" aria-label="Clear search" onClick={() => {
        setQuery(''); input.current?.focus();
      }}><X size={14} /></button>}
    </div>
    <div className="ext-installed-filters" role="group" aria-label={browse ? 'Filter by availability' : 'Filter by status'}>
      {options.map(option => <button type="button" key={option.id} aria-pressed={value === option.id}
        className={value === option.id ? 'is-active' : ''} onClick={() => onChange(option.id)}>{option.label}</button>)}
    </div>
    <button ref={trigger} type="button" className="settings-btn" aria-expanded={expanded} aria-controls={filterId}
      onClick={() => setExpanded(!expanded)}>
      <ListFilter size={15} /> Filters {filterCount > 0 && <span className="ext-installed-count">{filterCount}</span>}
    </button>
    <button type="button" className="settings-btn" title={sortDir === 'asc' ? 'Name A–Z' : 'Name Z–A'}
      aria-label={`Sort by name ${sortDir === 'asc' ? 'descending' : 'ascending'}`}
      onClick={() => setSortDir(sortDir === 'asc' ? 'desc' : 'asc')}>
      {sortDir === 'asc' ? <ArrowDownAZ size={15} /> : <ArrowUpAZ size={15} />} <span>Name</span>
    </button>
    <div className="ext-plugin-filter-options" id={filterId} hidden={!expanded}>
      {children}
      <button type="button" className="settings-btn" onClick={onReset}>Reset filters</button>
    </div>
  </div>;
}
