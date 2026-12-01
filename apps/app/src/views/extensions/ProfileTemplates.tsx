import { PopoverPicklist } from '../../components/ui/PopoverPicklist.js';
import { useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { ChevronRight, LayoutPanelLeft, Search } from 'lucide-react';
import type { MarketplaceCatalogRow, ProfileBotSuggestion, ProfileBotSuggestions as BotSuggestionCatalog, ViewProfileListing } from '@zana-ai/zcc-domain';
import type { MarketplaceEntry } from '@zana-ai/zcc-domain/product';
import { ProfileBinding } from '../../components/work-modes/profile-binding.js';
import { Modal } from '../../components/Modal.js';
import { BUNDLED_PROFILE_BOT_SUGGESTIONS, BUNDLED_PROFILE_LISTINGS } from '../../lib/starter-view-profiles.js';
import { currentWindowProfile, installedViewProfileSources, installViewProfile, openProfileLocation, profileCatalogue, subscribeViewProfiles, uniqueProfileName } from '../../lib/view-profiles.js';
import { listNavPanels, subscribePluginSlots } from '../../plugins/plugin-slots.js';
import { pluginWorkModes } from '../../lib/work-mode.js';
import { hasModeSidebar } from '../../lib/profile-destinations.js';
import type { PluginNavPanelRegistration } from '@zana-ai/zcc-plugin-sdk';
import { viewDestinationPluginId } from '@zana-ai/zcc-domain';
import { useProfileBotDirectory } from '../../lib/profile-bots.js';
import { ProfileBotSuggestions, selectedBotPins } from './ProfileBotSuggestions.js';
import { ProfileTemplateExport } from './ProfileTemplateExport.js';
import './profile-templates.css';

type Listing = { catalog: string; publisher: string; template: ViewProfileListing; botSuggestions: ProfileBotSuggestion[] };
const officialCatalog = 'builtin:official-profiles';
const keyOf = (row: Listing) => JSON.stringify([row.catalog, row.template.id]);

function suggestionsFor(catalog: BotSuggestionCatalog | undefined, template: ViewProfileListing) {
  return catalog?.profiles.find(row => row.id === template.id && row.version === template.version)?.bots ?? [];
}

function catalogListings(catalogs: MarketplaceCatalogRow[]) {
  const official = catalogs.find(c => c.official && c.name === 'official' && c.viewProfiles);
  const rows: Listing[] = official ? [] : BUNDLED_PROFILE_LISTINGS.map(template => ({
    catalog: officialCatalog, publisher: 'Zana Official', template, botSuggestions: suggestionsFor(BUNDLED_PROFILE_BOT_SUGGESTIONS, template)
  }));
  for (const catalog of catalogs) {
    for (const template of catalog.viewProfiles?.profiles ?? []) {
      rows.push({ catalog: catalog === official ? officialCatalog : catalog.source, publisher: catalog.displayName, template,
        botSuggestions: suggestionsFor(catalog.profileBotSuggestions, template) });
    }
  }
  return rows;
}

function newerVersion(version: string, installed: string[]) {
  // Schema versions consist of three bounded decimal components.
  const order = (v: string) => v.split('.').map(n => n.padStart(6, '0')).join('.');
  return installed.length > 0 && installed.every(v => order(v) < order(version));
}

export function ProfileTemplates({ catalogs, entries, onBack, onManageSources, onOpenPlugin }: {
  catalogs: MarketplaceCatalogRow[]; entries: MarketplaceEntry[]; onBack(): void;
  onManageSources?: () => void; onOpenPlugin?: (id: string, installed: boolean) => void;
}) {
  const shellProfile = useContext(ProfileBinding);
  const [query, setQuery] = useState('');
  const [reviewKey, setReviewKey] = useState<string>();
  const [notice, setNotice] = useState('');
  const [exporting, setExporting] = useState(false);
  const [sources, setSources] = useState(installedViewProfileSources);
  useEffect(() => subscribeViewProfiles(() => setSources(installedViewProfileSources())), []);
  const versionsOf = (row: Listing) => sources.filter(s => s.catalog === row.catalog && s.templateId === row.template.id).map(s => s.version);
  const rows = catalogListings(catalogs);
  const review = rows.find(row => keyOf(row) === reviewKey);
  const search = query.trim().toLowerCase();
  const filtered = rows.filter(({ template, publisher }) =>
    [template.name, template.description, publisher, ...template.requires.map(r => r.name)].some(value => value.toLowerCase().includes(search)));
  return <section className="settings-section ext-market">
    <div className="ext-market-scroller profile-templates">
      <div className="profile-templates-toolbar">
        <button className="settings-btn" type="button" onClick={onBack}>Back to Browse</button>
        <span className="profile-templates-toolbar-actions"><button type="button" className="settings-btn" onClick={() => setExporting(true)}>Export a view</button>
        {onManageSources && <button type="button" className="settings-btn" onClick={onManageSources}>Catalog sources</button>}</span>
      </div>
      <h3>Views</h3>
      <div className="ext-market-search">
        <Search size={14} aria-hidden="true" className="ext-market-search-icon" />
        <input className="ext-market-search-input" aria-label="Search views" placeholder="Search views…" value={query} onChange={e => setQuery(e.target.value)} />
      </div>
      {catalogs.filter(c => c.viewProfilesError).map(c => <p key={c.source} role="status" className="settings-help">{c.displayName} · {c.viewProfilesError}</p>)}
      {notice && <p role="status">{notice}</p>}
      <div className="profile-template-cards">{filtered.map(row => {
        const { template } = row;
        const versions = versionsOf(row);
        return <article className="profile-template-card" key={keyOf(row)}>
          <span className="profile-template-icon"><LayoutPanelLeft size={19} aria-hidden="true" /></span>
          <div><h4>{template.name}</h4><p>{template.description}</p>
            <small>{row.publisher} · v{template.version}{newerVersion(template.version, versions) ? ' · Update available' : versions.includes(template.version) ? ' · Installed' : ''}</small>
          </div>
          <button type="button" className="settings-btn" aria-label={`Preview ${template.name}`} onClick={() => { setNotice(''); setReviewKey(keyOf(row)); }}>Preview <ChevronRight size={13} aria-hidden="true" /></button>
        </article>;
      })}</div>
      {!filtered.length && <p role="status">No matching views.</p>}
    </div>
    {exporting && <ProfileTemplateExport profiles={profileCatalogue(pluginWorkModes(listNavPanels()))} selectedId={shellProfile?.binding.id ?? currentWindowProfile()}
      pluginNames={new Map(entries.map(e => [e.id, e.title]))} destinationsFor={shellProfile?.destinationsFor} onClose={() => setExporting(false)} />}
    {review && <TemplateReview key={JSON.stringify([keyOf(review), review.template.version])} row={review} previous={versionsOf(review)} entries={entries}
      onClose={() => setReviewKey(undefined)} onOpenPlugin={onOpenPlugin} onManageSources={onManageSources}
      onInstalled={id => { if (!openProfileLocation(id)) setNotice('View installed. Select it from the view switcher in the desktop app.'); setReviewKey(undefined); }} />}
  </section>;
}

function missingContribution(id: string, panels: readonly PluginNavPanelRegistration[]): boolean {
  const [kind, path] = id.split(':', 2);
  if (kind !== 'panel' && kind !== 'mode' && kind !== 'section') return false;
  const [pluginId, panelId, pageId] = path!.split('/');
  const panel = panels.find(p => p.pluginId === pluginId && p.id === panelId);
  if (kind === 'panel') return !panel;
  const mode = panel?.experimental_workMode;
  if (!mode) return true;
  if (kind === 'section') return !hasModeSidebar(mode);
  return mode.destinations ? !mode.destinations.some(page => page.id === pageId) : pageId !== 'overview';
}

function TemplateReview({ row, previous, entries, onClose, onOpenPlugin, onManageSources, onInstalled }: {
  row: Listing; previous: string[]; entries: MarketplaceEntry[]; onClose(): void; onOpenPlugin?: (id: string, installed: boolean) => void;
  onManageSources?: () => void; onInstalled(id: string): void;
}) {
  const { template, botSuggestions } = row;
  const directory = useProfileBotDirectory(botSuggestions.length > 0);
  const [selected, setSelected] = useState(new Map<string, string>());
  function selectBot(key: string, id?: string) {
    setError('');
    setSelected(current => {
      const next = new Map(current);
      if (id) next.set(key, id); else next.delete(key);
      return next;
    });
  }
  const panels = useSyncExternalStore(subscribePluginSlots, listNavPanels, listNavPanels);
  const provider = panels.find(panel => `${panel.pluginId}/${panel.id}` === template.provider);
  const [connections, setConnections] = useState<readonly { id: string; label: string }[]>([]);
  const [connection, setConnection] = useState('');
  const [connectionError, setConnectionError] = useState(false);
  const [error, setError] = useState('');
  const [name, setName] = useState(() => uniqueProfileName(template.name, profileCatalogue(pluginWorkModes(panels))));
  const isUpdate = newerVersion(template.version, previous);
  useEffect(() => {
    let current = true;
    setConnection('');
    setConnections([]);
    setConnectionError(false);
    if (provider?.experimental_workMode?.listConnections) {
      Promise.resolve().then(() => provider.experimental_workMode!.listConnections!(provider.pluginId)).then(result => {
        if (current) setConnections(result);
      }).catch(() => { if (current) setConnectionError(true); });
    }
    return () => { current = false; };
  }, [provider]);
  const visible = template.destinations.filter(d => d.visible);
  const home = visible.find(d => d.id === template.home)!;
  function install() {
    try {
      const pinnedBots = selectedBotPins(botSuggestions, directory.bots, selected);
      const id = installViewProfile({ ...template, name, pinnedBots }, connection || undefined, { catalog: row.catalog, templateId: template.id, version: template.version });
      onInstalled(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save the view.');
    }
  }
  return <Modal title={template.name} onClose={onClose} footer={<>
    <button className="settings-btn" onClick={onClose} type="button">Cancel</button>
    <button className="settings-btn primary" onClick={install} type="button" disabled={!name.trim()}>{isUpdate ? 'Install update as new copy' : previous.length ? 'Install another copy' : 'Install and open'}</button>
  </>}>
    <p>{template.description}</p><small>{row.publisher} · v{template.version}</small>
    <label className="profile-template-connection">View name
      <input value={name} maxLength={80} onChange={e => setName(e.target.value)} className="settings-input" />
    </label>
    <dl className="profile-template-details">
      <dt>Home</dt><dd>{home.label ?? home.id}</dd>
      <dt>Sidebar</dt><dd>{visible.map(d => d.label ?? d.id).join(' · ')}</dd>
      <dt>Record context</dt><dd>{template.showContext ? 'Shown' : 'Hidden'}</dd>
      <dt>Required plugins</dt><dd>{template.requires.length ? template.requires.map(dep => {
        const known = entries.find(e => e.id === dep.pluginId);
        const installed = known?.installed || panels.some(panel => panel.pluginId === dep.pluginId);
        const providerMissing = dep.pluginId === template.provider.split('/')[0] && !provider;
        const missingPanel = visible.some(d => viewDestinationPluginId(d.id) === dep.pluginId && missingContribution(d.id, panels));
        const configure = providerMissing || missingPanel;
        const status = installed ? (configure ? 'Update or enable provider' : 'Installed')
          : known ? 'Setup needed' : onManageSources ? 'Setup needed · Not in this catalog' : 'Set up in the desktop app';
        return <div key={dep.pluginId}>{dep.name} · {status}{' '}
          {(known || installed) && onOpenPlugin && (!installed || configure) && <button type="button" className="settings-btn" onClick={() => onOpenPlugin(dep.pluginId, !!installed)}>
            {installed ? 'Manage plugin' : 'View plugin'}
          </button>}
          {!known && !installed && onManageSources && <button type="button" className="settings-btn" onClick={() => { onClose(); onManageSources(); }}>Find a catalog</button>}
        </div>;
      }) : 'Built-in destinations'}</dd>
    </dl>
    {template.provider !== 'engineering' && <label className="profile-template-connection">Connection
      <PopoverPicklist ariaLabel="Connection" value={connection} onChange={setConnection} options={[
        { value: '', label: 'Choose later' }, ...connections.map(row => ({ value: row.id, label: row.label }))
      ]} />
    </label>}
    {connectionError && <p role="status" className="settings-help">Connections are unavailable. You can select one in Customize view after installation.</p>}
    {botSuggestions.length > 0 && <ProfileBotSuggestions suggestions={botSuggestions} directory={directory.bots} loading={directory.loading}
      failed={directory.errors.length > 0} selected={selected} onSelect={selectBot} />}
    <p className="settings-help">You can customize your copy after installation.</p>
    {error && <p role="alert" className="modal-error">{error}</p>}
  </Modal>;
}
