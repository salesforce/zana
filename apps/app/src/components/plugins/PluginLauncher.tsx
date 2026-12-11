import { createContext, useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { ArrowUpRight, Search } from 'lucide-react';
import { Modal } from '../Modal.js';
import { useMergedModules } from '../../modules/index.js';
import { refreshPluginApps, usePluginAppModules } from '../../plugins/plugin-app-loader.js';
import { listNavPanels, listProjectTabs, projectTabView, subscribePluginSlots } from '../../plugins/plugin-slots.js';
import { useProjectTabAvailability } from '../../hooks/useProjectTabAvailability.js';
import { PluginBrandIcon } from '../../views/extensions/PluginBrandIcon.js';
import { pluginLauncherEntries, type PluginLauncherEntry } from './plugin-launcher-entries.js';
import './plugin-launcher.css';

export const OpenPluginLauncher = createContext<((opener: HTMLElement, visibleHrefs: string[]) => void) | null>(null);
export const OPEN_PLUGIN_LABEL = 'Open plugin';

export function PluginLauncher({ visibleHrefs, projectId, opener, onClose, onOpen }: {
  visibleHrefs: readonly string[];
  projectId?: string;
  opener: HTMLElement;
  onClose(): void;
  onOpen(entry: PluginLauncherEntry): void;
}) {
  const entries = usePluginAppModules(state => state.entries);
  const ready = usePluginAppModules(state => state.reconciled);
  const panels = useSyncExternalStore(subscribePluginSlots, listNavPanels, listNavPanels);
  const tabs = useSyncExternalStore(subscribePluginSlots, listProjectTabs, listProjectTabs);
  const tabAvailability = useProjectTabAvailability(projectId ?? '', projectId ? tabs : [], tab => projectTabView(tab, tabs));
  const modules = useMergedModules();
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState<string>();
  const [loading, setLoading] = useState(!ready);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();

  useEffect(() => {
    input.current?.focus();
  }, []);
  useEffect(() => {
    if (ready) return;
    let active = true;
    void refreshPluginApps().finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [ready]);

  const terms = query.trim().toLocaleLowerCase().split(/\s+/);
  const rows = pluginLauncherEntries(entries, panels, tabs, modules, visibleHrefs, projectId ? { id: projectId, tabAvailability } : undefined)
    .filter(row => terms.every(term => `${row.title} ${row.pluginName} ${row.description}`.toLocaleLowerCase().includes(term)));
  const index = Math.max(0, rows.findIndex(row => row.href === highlight));
  const active = rows[index];
  const activeId = active ? `${listId}-${index}` : undefined;

  function resetHighlight() {
    setHighlight(undefined);
    if (list.current) list.current.scrollTop = 0;
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || !active) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      onOpen(active);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = (index + step + rows.length) % rows.length;
      setHighlight(rows[next]!.href);
      list.current?.children[next]?.scrollIntoView?.({ block: 'nearest' });
    }
  }

  return <Modal title={OPEN_PLUGIN_LABEL} onClose={onClose} returnFocusTo={opener}
    className="plugin-launcher" bodyClassName="plugin-launcher-body">
    <div className="plugin-launcher-search">
      <Search size={17} aria-hidden="true" />
      <input ref={input} role="combobox" aria-label="Search plugins" aria-expanded="true"
        aria-controls={listId} aria-autocomplete="list" aria-activedescendant={activeId}
        placeholder="Search plugins…" value={query} onKeyDown={onKeyDown}
        onChange={event => { setQuery(event.target.value); resetHighlight(); }} />
    </div>
    <ul className="plugin-launcher-results" id={listId} ref={list} role="listbox" aria-label="Plugins outside this View">
      {rows.map((row, position) => (
        <li key={row.href} role="option" tabIndex={-1} id={`${listId}-${position}`}
          aria-selected={position === index} onMouseMove={() => setHighlight(row.href)} onClick={() => onOpen(row)}>
          <PluginBrandIcon icon={row.icon} size={20} />
          <span className="plugin-launcher-result-copy">
            <strong>{row.title}</strong>
            {row.title !== row.pluginName && <span>{row.pluginName}</span>}
            {row.description && <small>{row.description}</small>}
          </span>
          <ArrowUpRight className="plugin-launcher-result-arrow" size={14} aria-hidden="true" />
        </li>
      ))}
    </ul>
    {!active && <p className="plugin-launcher-empty" role="status">
      {!ready ? loading ? 'Loading plugins…' : 'Could not load installed plugins.'
        : query.trim() ? 'No plugins match your search.'
        : 'No plugins to open outside this View.'}
    </p>}
  </Modal>;
}
