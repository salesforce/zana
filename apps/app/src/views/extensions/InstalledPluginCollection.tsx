import type { PluginUpdatePolicy } from '@zana-ai/zcc-domain/product';
import { PopoverPicklist } from '../../components/ui/PopoverPicklist.js';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import './installed-plugin-collection.css';
import { CheckCircle2, ChevronRight, RefreshCw, AlertTriangle, Package, FolderOpen, Globe } from 'lucide-react';
import { PluginToolbar, type PluginSearch } from './PluginToolbar.js';
import { PluginAttention } from './PluginAttention.js';
import { InstalledPluginCard } from './InstalledPluginCard.js';
import {
  filterInstalledRows, rowEnabled, type HubRow
} from './installed-plugins.js';
import { filterCollectionRows, groupInstalledRows, type InstalledStatusFilter } from './installed-collection.js';
import { installedCapabilities, installedSource } from './plugin-presentation.js';
import { installedRuntimeStatus } from './installed-row-status.js';
import { pluginUpdateDelivery, pluginUpdatePolicy } from './PluginUpdateDetails.js';
import { pluginAvailableVersion } from './plugin-row-update.js';

const STATUS_FILTERS: { id: InstalledStatusFilter; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'enabled', label: 'Enabled' }, { id: 'disabled', label: 'Disabled' }
];

const collectionMemory = new Map<boolean, { query: string; source: string; capability: string; issuesOnly: boolean; status: InstalledStatusFilter; sortDir: 'asc' | 'desc'; agentsExpanded: boolean; scrollTop: number }>();
export function clearInstalledCollectionMemory() { collectionMemory.clear(); }

export interface UpdateCheck {
  run: () => void;
  checking: boolean;
  disabled?: boolean;
  checkedAt?: number;
  failed?: boolean;
}

export function InstalledPluginCollection({
  rows, onOpen, onBrowse, headerActions, packs, mobileHeader, selectedId, defaultUpdates = false,
  renderBrowse, onInstalled, catalogCount, hideHeading, updateCheck, showTabs = false
}: {
  renderBrowse?: (search: PluginSearch) => ReactNode;
  onInstalled?: () => void;
  catalogCount?: number;
  hideHeading?: boolean;
  updateCheck?: UpdateCheck;
  showTabs?: boolean;
  rows: HubRow[];
  onOpen: (id: string) => void;
  onBrowse: () => void;
  headerActions?: ReactNode;
  packs?: ReactNode | ((query: string) => ReactNode);
  mobileHeader?: ReactNode;
  selectedId?: string | null;
  defaultUpdates?: boolean;
}) {
  const remembered = useRef(collectionMemory.get(defaultUpdates));
  const [query, setQuery] = useState(remembered.current?.query ?? '');
  const [source, setSource] = useState(remembered.current?.source ?? 'all');
  const [capability, setCapability] = useState(remembered.current?.capability ?? 'all');
  const [issuesOnly, setIssuesOnly] = useState(remembered.current?.issuesOnly ?? false);
  const [status, setStatus] = useState<InstalledStatusFilter>(remembered.current?.status ?? 'all');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(remembered.current?.sortDir ?? 'asc');
  const [updatesOnly, setUpdatesOnly] = useState(defaultUpdates);
  const [delivery, setDelivery] = useState<PluginUpdatePolicy | null>(null);
  const browsing = !!renderBrowse;
  const [agentsExpanded, setAgentsExpanded] = useState(remembered.current?.agentsExpanded ?? false);
  const scroller = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (rows.length && scroller.current && !restored.current) {
      scroller.current.scrollTop = remembered.current?.scrollTop ?? 0;
      restored.current = true;
    }
  }, [rows]);
  useEffect(() => {
    collectionMemory.set(defaultUpdates, { query, source, capability, issuesOnly, status, sortDir, agentsExpanded,
      scrollTop: collectionMemory.get(defaultUpdates)?.scrollTop ?? 0 });
  }, [defaultUpdates, query, source, capability, issuesOnly, status, sortDir, updatesOnly, agentsExpanded]);
  const agentsId = useId();
  const sources = [...new Set(rows.map(installedSource))].sort();
  const selectedSource = sources.includes(source) ? source : 'all';
  const capabilities = [...new Set(rows.flatMap(installedCapabilities))].sort();
  const selectedCapability = capabilities.includes(capability) ? capability : 'all';
  const visible = useMemo(() => {
    const sorted = filterInstalledRows(rows, updatesOnly ? '' : query, 'all', sortDir);
    if (updatesOnly) return filterCollectionRows(sorted, 'all', true);
    return filterCollectionRows(sorted, status, false).filter(row =>
      (!delivery || pluginUpdatePolicy(row.plugin) === delivery) &&
      (selectedSource === 'all' || installedSource(row) === selectedSource) &&
      (selectedCapability === 'all' || installedCapabilities(row).includes(selectedCapability)) &&
      (!issuesOnly || installedRuntimeStatus(row) !== null));
  }, [rows, query, selectedSource, sortDir, status, updatesOnly, selectedCapability, issuesOnly, delivery]);
  const { tools, agents } = groupInstalledRows(visible);
  const enabledCount = visible.filter(rowEnabled).length;
  const updateCount = rows.filter((row) => pluginAvailableVersion(row) !== null).length;
  // A collapsed category must never hide a search/filter result.
  useEffect(() => {
    if (query.trim() || status !== 'all' || selectedSource !== 'all' || capability !== 'all' || issuesOnly || updatesOnly || delivery) setAgentsExpanded(true);
  }, [query, status, selectedSource, updatesOnly, capability, issuesOnly, delivery]);
  useEffect(() => {
    if (issuesOnly && rows.length && !rows.some(row => installedRuntimeStatus(row))) setIssuesOnly(false);
  }, [issuesOnly, rows]);
  const showAgents = agentsExpanded;

  const resetFilters = () => {
    setSource('all'); setCapability('all'); setDelivery(null); setIssuesOnly(false);
  };
  const selectCollection = (updates: boolean) => {
    if (browsing) onInstalled?.();
    setUpdatesOnly(updates);
    if (scroller.current) scroller.current.scrollTop = 0;
  };
  const filters = Number(selectedSource !== 'all') + Number(selectedCapability !== 'all') + Number(!!delivery);
  const tabs = [
    { label: 'Installed', active: !browsing && !updatesOnly, count: rows.length, select: () => selectCollection(false) },
    { label: 'Browse', active: browsing, count: catalogCount, select: () => { setUpdatesOnly(false); onBrowse(); } },
    { label: 'Updates', active: !browsing && updatesOnly, count: updateCount || undefined, select: () => selectCollection(true) }
  ];
  const lastCheck = rows.reduce((time, row) => Math.max(time, row.plugin?.updateCheck?.checkedAt ?? 0), updateCheck?.checkedAt ?? 0);
  const failed = updateCheck?.failed || rows.some(row => row.plugin?.updateCheck?.outcome === 'unavailable');
  const policies = new Map<PluginUpdatePolicy, number>();
  if (updatesOnly) {
    for (const row of rows) {
      const policy = pluginUpdatePolicy(row.plugin);
      policies.set(policy, (policies.get(policy) ?? 0) + 1);
    }
  }
  const renderCard = (row: HubRow) => <InstalledPluginCard key={row.module.id} row={row} selected={row.module.id === selectedId} onOpen={() => onOpen(row.module.id)} />;

  return (
    <section className="ext-installed ext-installed-collection">
      {!hideHeading && <>
      {mobileHeader}
      <header className="ext-installed-header">
        <div><h3>Plugins</h3><p className="settings-help">Manage your tools, skills, and integrations.</p></div>
        <div className="ext-installed-header-actions">{headerActions}</div>
      </header>
      <div className="ext-collection-navigation">
        <nav className="ext-installed-collection-tabs" role={showTabs ? 'tablist' : undefined} aria-label="Plugin collections"
          onKeyDown={event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            const index = tabs.findIndex(tab => tab.active);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
              : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
            event.preventDefault();
            event.currentTarget.querySelectorAll('button')[next]?.focus();
            tabs[next]!.select();
          }}>
          {tabs.map(tab => <button key={tab.label} type="button" className={tab.active ? 'is-active' : ''}
            role={showTabs ? 'tab' : undefined} aria-selected={showTabs ? tab.active : undefined}
            aria-pressed={showTabs ? undefined : tab.active} aria-label={tab.label}
            tabIndex={showTabs && !tab.active ? -1 : undefined} onClick={tab.select}>
            {tab.label}{tab.count !== undefined && <span className="ext-installed-count">{tab.count}</span>}
          </button>)}
        </nav>
        <PluginAttention rows={rows} issuesOnly={!browsing && !updatesOnly && issuesOnly} onReview={() => {
          const next = browsing || updatesOnly || !issuesOnly;
          selectCollection(false); resetFilters(); setIssuesOnly(next); setQuery(''); setStatus('all');
        }} />
      </div>
      </>}
      {renderBrowse ? renderBrowse({ query, setQuery }) : <>
      {!updatesOnly && <PluginToolbar query={query} setQuery={setQuery} sortDir={sortDir} setSortDir={setSortDir}
        options={STATUS_FILTERS} value={status} onChange={setStatus} filterCount={filters} onReset={resetFilters}>
        {capabilities.length > 0 && <PopoverPicklist className="ext-installed-publisher-filter" ariaLabel="Filter by capability"
          value={selectedCapability} onChange={setCapability} options={[
            { value: 'all', label: 'All capabilities' }, ...capabilities.map(item => ({ value: item, label: item }))
          ]} />}
        {sources.length > 1 && <PopoverPicklist className="ext-installed-publisher-filter" ariaLabel="Filter by source"
          value={selectedSource} onChange={setSource} options={[
            { value: 'all', label: 'All sources' }, ...sources.map(item => ({ value: item, label: item }))
          ]} />}
      </PluginToolbar>}
      <div className="ext-plugin-workbench">
      <div className="ext-installed-scroller ext-plugin-collection-main" ref={scroller} onScroll={event => {
        const saved = collectionMemory.get(defaultUpdates); if (saved) saved.scrollTop = event.currentTarget.scrollTop;
      }}>
        {!updatesOnly && !filters && !issuesOnly && status === 'all' && (typeof packs === 'function' ? packs(query) : packs)}
        {!updatesOnly && delivery && <div className="ext-delivery-filter">{pluginUpdateDelivery({ updatePolicy: delivery })}
          <button type="button" className="settings-btn" onClick={() => setDelivery(null)}>Clear filter</button></div>}
        {updatesOnly && <div className="ext-plugin-current" role="status">
          {failed ? <AlertTriangle size={22} /> : updateCount || updateCheck?.checking ? <RefreshCw size={22} /> : <CheckCircle2 size={22} />}
          <div><h4>{updateCheck?.checking ? 'Checking for updates…' : updateCount
            ? `${updateCount} update${updateCount === 1 ? '' : 's'} available` : failed ? 'Update check incomplete' : 'No pending updates'}</h4>
            <p>{failed ? 'Some sources could not be checked. Try again.' : lastCheck
              ? `Last checked ${new Date(lastCheck).toLocaleString()}` : 'No update check recorded yet.'}</p></div>
          {updateCheck && <button type="button" className="settings-btn" disabled={updateCheck.checking || updateCheck.disabled}
            onClick={updateCheck.run}><RefreshCw size={14} className={updateCheck.checking ? 'ext-spin' : undefined} /> Check for updates</button>}
        </div>}
        {visible.length === 0 && !(updatesOnly && updateCount === 0) ? (
          <p className="ext-installed-empty" role="status">
            {rows.length === 0 ? 'No plugins installed. Browse plugins or add your own.'
              : query.trim() ? `No plugins match “${query.trim()}”.`
              : 'No plugins match these filters.'}
          </p>
        ) : <>
          {agents.length > 0 ? <section className="ext-installed-agents" aria-label="Coding agents">
            <button type="button" className="ext-installed-group-toggle" aria-expanded={showAgents} aria-controls={agentsId}
              onClick={() => setAgentsExpanded(!showAgents)}>
              <ChevronRight size={14} aria-hidden="true" /><span>Coding agents</span>
              <span className="ext-installed-section-count">{agents.length}</span>
              <span className="ext-installed-group-meta">{agents.filter(rowEnabled).length} enabled</span>
            </button>
            {!showAgents ? <p className="ext-installed-group-help">Your providers and CLI integrations, together in one place.</p> : null}
            <div id={agentsId} hidden={!showAgents}>
              <div className="ext-installed-panel" role="list" aria-label="Installed coding agents">{agents.map(renderCard)}</div>
            </div>
          </section> : null}
          {tools.length > 0 ? <section aria-label={updatesOnly ? 'Plugin updates' : 'Tools & integrations'}>
            <div className="ext-installed-section-heading"><h4>{updatesOnly ? 'Ready for a refresh' : 'Tools & integrations'}</h4>
              <span className="ext-installed-section-count">{tools.length}</span></div>
            <div className="ext-installed-table-heading" aria-hidden="true"><span>Plugin</span><span>What it adds</span><span>Installed from</span><span>Status</span><span /><span /></div>
            <div className="ext-installed-panel" role="list" aria-label="Installed plugins">{tools.map(renderCard)}</div>
          </section> : null}
        </>}
        {updatesOnly ? <section className="ext-plugin-update-policies" aria-label="Update delivery">
          <h4>How your plugins update</h4>
          {[...policies].map(([policy, count]) => {
            const label = pluginUpdateDelivery({ updatePolicy: policy });
            const bundled = policy === 'bundled';
            const local = policy === 'local';
            const Icon = bundled ? Package : local ? FolderOpen : Globe;
            return <button key={label} type="button" onClick={() => {
              resetFilters(); setStatus('all'); setQuery(''); setDelivery(policy); selectCollection(false);
            }}>
              <Icon size={18} /><span><strong>{label}</strong><small>{bundled ? 'New versions arrive with the app.'
                : local ? 'Update these plugins in their source folders.'
                : policy === 'migration-required' ? 'Open the plugin for migration instructions.' : 'Review and apply updates here.'}</small></span>
              <span>{count} {count === 1 ? 'plugin' : 'plugins'}</span><ChevronRight size={15} />
            </button>;
          })}
        </section> : <footer className="ext-installed-collection-footer">
          <span>{enabledCount} {enabledCount === 1 ? 'plugin' : 'plugins'} enabled</span>
          <span aria-live="polite">{visible.length} of {rows.length} plugins</span>
        </footer>}
      </div>
      </div>
      </>}
    </section>
  );
}
