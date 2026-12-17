import { product } from '../../lib/product-client.js';
import { PLUGIN_CREATE_UI_ENABLED } from '../../lib/plugin-create-ui.js';
import { hasDesktopBridge } from '../../lib/app-surface.js';
import { DelayedStencilList } from '../../components/ui/Skeleton.js';
/**
 * Plugins → Browse (Marketplace). Lists first-party plugins the app ships
 * (offline) plus configured community catalogs and, when opted in, the signed
 * remote registry.
 *
 * The catalog comes from `product.extensions.marketplaceList()`. Each row is a
 * {@link MarketplaceEntry} already joined with this host's install state
 * (installed / hasUpdate / compatible), so the button label is a pure projection
 * of those flags — no extension id is hard-coded here (Rule #6: we iterate
 * `entry.id` variables; the renderer guard enforces no bare literal).
 *
 * Install/Update routes through `extensions.install({kind:'marketplace', id})`
 * or `{kind:'bundled', id}` for first-party rows. Main owns both trust paths;
 * the renderer only names the source kind + id. A permission-widening remote
 * release comes back as a typed `NEEDS_CONSENT` failure we surface inline.
 */

import { PluginToolbar, type PluginSearch } from './PluginToolbar.js';
import { usePluginCatalog, type PluginCatalog } from './usePluginCatalog.js';
import { isViewCollection } from '../../lib/view-profiles.js';
import { useFolderInstallEnabled } from '@/lib/use-folder-install-enabled';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { FolderOpen, ChevronDown, Plus } from 'lucide-react';
import type { MarketplaceEntry } from '@zana-ai/zcc-domain/product';
import { PERMISSION_LABELS, pluginCapabilityLines } from '@/components/ExtensionConsent';
import { InstallFromGitDialog } from '@/components/InstallFromGitDialog';
import { Modal } from '@/components/Modal';
import { PopoverPicklist } from '@/components/ui/PopoverPicklist';
import { PromptModal } from '@/components/PromptModal';
import {
  BrowseArchetypeCards,
  BrowseHeroCarousel
} from '@/components/plugin/browse-hero/BrowseHeroCarousel';
import { nextComposerRequestNonce } from '@/components/plugin/browse-hero/browse-hero-archetypes';
import { CREATE_PLUGIN_PROMPT } from '@/lib/create-resource-prompts';
import { getPluginBrowseRoutePath, getPluginDetailRoutePath } from '@/lib/route-paths';
import { filterMarketplaceEntries, type MarketplaceTag } from './marketplace-filter.js';
import { reportHubInstallFailure } from './hub-install.js';
import { useUi } from '@/store';
import { PluginAuthorPage } from './PluginAuthorPage.js';
import { PluginCatalogGrid } from './PluginCatalogCard.js';
import { ProfileTemplates } from './ProfileTemplates.js';
import { PluginPacksCollection } from './PluginPacksCollection.js';
import {
  pluginCategoryFilterId,
  pluginCategoryFilterOptions,
  sortPluginEntries
} from './plugin-browse-discovery.js';

const MARKET_FILTERS: { id: MarketplaceTag | 'all'; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'official', label: 'Official' },
  { id: 'community', label: 'Community' },
  { id: 'update', label: 'Update' }
];

export function MarketplaceView({
  toolbarExtra, catalog, search
}: {
  catalog?: PluginCatalog;
  search?: PluginSearch;
  toolbarExtra?: ReactNode;
} = {}) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const creating = searchParams.get('view') === 'create';
  const authorKeyParam = searchParams.get('author');
  const [prompt, setPrompt] = useState(CREATE_PLUGIN_PROMPT);
  const [composing, setComposing] = useState(PLUGIN_CREATE_UI_ENABLED && creating);
  const [heroRequest, setHeroRequest] = useState<{ nonce: number; seed?: string } | null>(() =>
    PLUGIN_CREATE_UI_ENABLED && creating ? { nonce: nextComposerRequestNonce(), seed: CREATE_PLUGIN_PROMPT } : null
  );
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [rowError, setRowError] = useState<Record<string, string>>({});
  const standalone = usePluginCatalog(!catalog);
  const { entries, setEntries, error, refresh, catalogs, catalogRevision, sources, catalogsDialog, setCatalogsOpen } = catalog ?? standalone;
  const [localQuery, setLocalQuery] = useState('');
  const query = search?.query ?? localQuery;
  const setQuery = search?.setQuery ?? setLocalQuery;
  const [gitOpen, setGitOpen] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<MarketplaceEntry | null>(null);
  const [tag, setTag] = useState<MarketplaceTag | 'all'>('all');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [categoryFilters, setCategoryFilters] = useState<string[]>([]);
  const [showInstalled, setShowInstalled] = useState(false);
  const [availability, setAvailability] = useState('all');
  const [npmOpen, setNpmOpen] = useState(false);
  const [installMenuOpen, setInstallMenuOpen] = useState(false);
  const installMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!installMenuOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (installMenuRef.current && !installMenuRef.current.contains(e.target as Node)) {
        setInstallMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setInstallMenuOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [installMenuOpen]);

  const install = (entry: MarketplaceEntry) => {
    const verb = entry.hasUpdate ? 'Updating…' : 'Installing…';
    setBusy((b) => ({ ...b, [entry.id]: verb }));
    setRowError((e) => {
      const next = { ...e };
      delete next[entry.id];
      return next;
    });
    const source =
      entry.source === 'bundled'
        ? ({ kind: 'bundled', id: entry.id } as const)
        : ({ kind: 'marketplace', id: entry.id } as const);
    product.extensions
      .install(source)
      .then((res) => {
        if (!res.ok) {
          setRowError((e) => ({ ...e, [entry.id]: res.message }));
          return;
        }
        setEntries((current) =>
          (current ?? []).map((row) =>
            row.id === entry.id
              ? { ...row, installed: true, installedVersion: row.installedVersion ?? row.version }
              : row
          )
        );
        refresh();
        navigate(getPluginDetailRoutePath(entry.id, { view: 'installed' }));
      })
      .catch((err) =>
        setRowError((e) => ({
          ...e,
          [entry.id]: err instanceof Error ? err.message : String(err)
        }))
      )
      .finally(() =>
        setBusy((b) => {
          const next = { ...b };
          delete next[entry.id];
          return next;
        })
      );
  };

  const filtered = useMemo(() => {
    if (!entries) return entries;
    return filterMarketplaceEntries(entries, query, tag).filter((entry) =>
      availability === 'all' || entry.installed === (availability === 'installed'));
  }, [entries, query, tag, availability]);

  const categoryOptions = useMemo(
    () => pluginCategoryFilterOptions(filtered ?? [], categoryFilters),
    [filtered, categoryFilters]
  );

  const visibleEntries = useMemo(() => {
    if (!filtered) return [];
    if (categoryFilters.length === 0) return filtered;
    const selected = new Set(categoryFilters);
    return filtered.filter((entry) => selected.has(pluginCategoryFilterId(entry)));
  }, [categoryFilters, filtered]);

  const gridEntries = useMemo(
    () => sortPluginEntries(visibleEntries, 'name', sortDir),
    [sortDir, visibleEntries]
  );

  const openPlugin = (entry: MarketplaceEntry) => {
    navigate(getPluginDetailRoutePath(entry.id, entry.installed ? { view: 'installed' } : undefined));
  };
  const openAuthor = (author: string) => {
    navigate(`${getPluginBrowseRoutePath()}?author=${encodeURIComponent(author)}`);
  };
  const startCreate = () => {
    setPrompt(CREATE_PLUGIN_PROMPT);
    setComposing(true);
    setHeroRequest({ nonce: nextComposerRequestNonce(), seed: CREATE_PLUGIN_PROMPT });
    navigate(`${getPluginBrowseRoutePath()}?view=create`);
  };
  const backToBrowse = () => {
    setComposing(false);
    setHeroRequest(null);
    setSearchParams({});
  };
  const onComposingChange = useCallback(
    (next: boolean) => {
      setComposing(next);
      if (next) {
        setSearchParams({ view: 'create' });
        return;
      }
      setHeroRequest(null);
      if (searchParams.get('view') === 'create') setSearchParams({});
    },
    [searchParams, setSearchParams]
  );

  const hasCatalog = !!entries && entries.length > 0;
  const confirmDialog = pendingConfirm ? (
    <PluginInstallConfirm
      entry={pendingConfirm}
      onCancel={() => setPendingConfirm(null)}
      onConfirm={() => {
        const entry = pendingConfirm;
        setPendingConfirm(null);
        install(entry);
      }}
    />
  ) : null;

  const installMenus = (
    <>
      {gitOpen && <InstallFromGitDialog onClose={() => setGitOpen(false)} />}
      {npmOpen && (
        <PromptModal
          title="Install from npm"
          hint="Package name or name@version. Installs through PluginService as npm:spec."
          label="Package"
          placeholder="zcc-plugin-notes"
          confirmLabel="Install"
          onClose={() => setNpmOpen(false)}
          onSubmit={(spec) => {
            setNpmOpen(false);
            product.extensions
              .install({ kind: 'npm', spec })
              .then((res) => reportHubInstallFailure(res, useUi.getState().pushToast))
              .catch((err) =>
                useUi.getState().pushToast(err instanceof Error ? err.message : String(err), 'error')
              );
          }}
        />
      )}
    </>
  );

  const folderInstallEnabled = useFolderInstallEnabled();
  const createSplit = !folderInstallEnabled ? null : (
    <div className="ext-install-menu-wrap ext-install-split" ref={installMenuRef}>
      <button type="button" className="settings-btn primary" onClick={() => setInstallMenuOpen((v) => !v)} aria-expanded={installMenuOpen} aria-haspopup="menu">
        <Plus size={14} />
        Add plugin
      </button>
      <button
        type="button"
        className="settings-btn primary ext-install-split-toggle"
        onClick={() => setInstallMenuOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={installMenuOpen}
        aria-label="Install a plugin"
        title="Install from a local folder, archive, git repository, or npm"
      >
        <ChevronDown size={12} />
      </button>
      {installMenuOpen && (
        <div className="ext-install-menu" role="menu" aria-label="Install from">
          {/* Create a plugin is hidden while plugin installs are restricted (issue 1053).
          <button type="button" role="menuitem" className="ext-install-menu-item" onClick={() => { setInstallMenuOpen(false); startCreate(); }}><Plus size={14} />Create a plugin</button>
          */}
          <button
            type="button"
            role="menuitem"
            className="ext-install-menu-item"
            onClick={() => {
              setInstallMenuOpen(false);
              product.extensions
                .install({ kind: 'localDir' })
                .then((res) => reportHubInstallFailure(res, useUi.getState().pushToast))
                .catch((err) =>
                  useUi.getState().pushToast(err instanceof Error ? err.message : String(err), 'error')
                );
            }}
          >
            <FolderOpen size={14} />
            Folder…
          </button>
          {/* Archive, repository and npm installs are blocked by policy (issue 1053).
          <button
            type="button"
            role="menuitem"
            className="ext-install-menu-item"
            onClick={() => {
              setInstallMenuOpen(false);
              product.extensions
                .install({ kind: 'localArchive' })
                .then((res) => reportHubInstallFailure(res, useUi.getState().pushToast))
                .catch((err) =>
                  useUi.getState().pushToast(err instanceof Error ? err.message : String(err), 'error')
                );
            }}
          >
            <FileArchive size={14} />
            Archive…
          </button>
          <button
            type="button"
            role="menuitem"
            className="ext-install-menu-item"
            onClick={() => {
              setInstallMenuOpen(false);
              setGitOpen(true);
            }}
          >
            <GitBranch size={14} />
            Repository…
          </button>
          <button
            type="button"
            role="menuitem"
            className="ext-install-menu-item"
            onClick={() => {
              setInstallMenuOpen(false);
              setNpmOpen(true);
            }}
          >
            <Package size={14} />
            npm package…
          </button>
          */}
        </div>
      )}
    </div>
  );

  const browseProfiles = () => setSearchParams({ collection: 'views' });
  if (isViewCollection(searchParams)) return <>
    <ProfileTemplates catalogs={catalogs ?? []} entries={entries ?? []} onBack={backToBrowse}
      onManageSources={hasDesktopBridge() ? () => setCatalogsOpen(true) : undefined}
      onOpenPlugin={(id, installed) => navigate(getPluginDetailRoutePath(id, installed ? { view: 'installed' } : undefined))} />
    {!catalog && catalogsDialog}
  </>;

  if (!hasDesktopBridge()) return <section className="settings-section ext-market" data-testid="desktop-plugin-install-notice">
    <h3>Install plugins on the owner’s desktop</h3>
    <p>Open Zana on the computer that owns this instance to install plugins. Supported installed plugins are shared with all connected clients.</p>
  </section>;

  if (authorKeyParam) {
    return (
      <section className="settings-section ext-market">
        <div className="ext-market-scroller">
          <PluginAuthorPage
            authorKey={authorKeyParam}
            entries={entries ?? []}
            busy={busy}
            errors={rowError}
            onBack={backToBrowse}
            onOpen={openPlugin}
            onInstall={(entry) => setPendingConfirm(entry)}
          />
        </div>
        {installMenus}
        {confirmDialog}
      </section>
    );
  }

  return (
    <section className="settings-section ext-market">
      {!catalog && <div className="ext-market-toolbar">
        <div className="settings-btn-row ext-market-toolbar-actions">
          {createSplit}
          <button type="button" className="settings-btn" onClick={browseProfiles}>Views</button>
          <button type="button" className="settings-btn" onClick={() => setCatalogsOpen(true)}>Catalog sources</button>
          {sources}{toolbarExtra}
        </div>
      </div>}
      {!composing && hasCatalog && <PluginToolbar query={query} setQuery={setQuery} browse resultCount={`${visibleEntries.length} of ${entries?.length ?? 0}`}
        sortDir={sortDir} setSortDir={setSortDir} value={availability} onChange={setAvailability}
        options={[{ id: 'all', label: 'All' }, { id: 'available', label: 'Available' }, { id: 'installed', label: 'Installed' }]}
        filterCount={Number(tag !== 'all') + categoryFilters.length}
        onReset={() => { setTag('all'); setCategoryFilters([]); }}>
        <PopoverPicklist ariaLabel="Filter by marketplace" value={tag} onChange={setTag} searchable={false}
          options={MARKET_FILTERS.filter(filter => filter.id !== 'update')
            .map(filter => ({ value: filter.id, label: filter.id === 'all' ? 'All marketplaces' : filter.label }))} />
        <PopoverPicklist ariaLabel="Filter by category" value={categoryFilters[0] ?? 'all'}
          onChange={value => setCategoryFilters(value === 'all' ? [] : [value])}
          options={[{ value: 'all', label: 'All categories' }, ...categoryOptions.map(option => ({ value: option.id, label: option.label }))]} />
      </PluginToolbar>}

      <div className="ext-market-scroller">
        {composing ? <BrowseHeroCarousel
          composing={composing}
          prompt={prompt}
          onPromptChange={setPrompt}
          onComposingChange={onComposingChange}
          openRequest={heroRequest}
        /> : null}

        {composing ? (
          <>
            <button type="button" className="settings-btn ext-browse-back-create" onClick={backToBrowse}>
              Back to Browse
            </button>
            <BrowseArchetypeCards
              onSelect={(next) => {
                setPrompt(next);
                setHeroRequest({ nonce: nextComposerRequestNonce(), seed: next });
              }}
            />
          </>
        ) : (
          <>

            {availability === 'all' && tag === 'all' && !categoryFilters.length &&
              <PluginPacksCollection mode="browse" query={query} catalogEntries={entries} catalogRevision={catalogRevision} />}

            {error && <p className="modal-error">{error}</p>}

            {entries === null ? (
              <DelayedStencilList label="Loading marketplace" className="zcc-stencil-padded" />
            ) : entries.length === 0 ? (
              <p className="settings-help settings-help--muted">
                No plugins to show. Check your catalog sources or refresh them to try again.
              </p>
            ) : visibleEntries.length === 0 ? (
              <p className="settings-help settings-help--muted">
                {query.trim()
                  ? `No plugins match “${query.trim()}”.`
                  : 'No plugins match these filters.'}
              </p>
            ) : <>
              {[
                { key: 'available', title: 'Available to install', rows: gridEntries.filter((entry) => !entry.installed) },
                { key: 'installed', title: 'Already in your app', rows: gridEntries.filter((entry) => entry.installed) }
              ].filter((group) => group.rows.length > 0).map((group) => <section key={group.key} aria-label={group.title}>
                <header className="ext-browse-collection-heading"><h3>{group.title}<span>{group.rows.length}</span></h3>
                  {group.key === 'installed' && group.rows.length > 6 ? <button type="button" className="settings-btn" onClick={() => setShowInstalled(!showInstalled)}>
                    {showInstalled ? 'Show fewer' : `Show all ${group.rows.length}`}</button> : null}
                </header>
                <PluginCatalogGrid entries={group.key === 'installed' && !showInstalled && !query.trim() ? group.rows.slice(0, 6) : group.rows}
                  showCategory busy={busy} errors={rowError} onOpen={openPlugin}
                  onInstall={(entry) => setPendingConfirm(entry)} onOpenAuthor={openAuthor} />
              </section>)}
            </>}

          </>
        )}
      </div>
      {installMenus}
      {confirmDialog}
      {!catalog && catalogsDialog}
    </section>
  );
}

export { MarketplaceView as Marketplace };

/**
 * Pre-install publisher-trust confirm. Uses the shared {@link Modal} so the
 * backdrop portals to `document.body` — the Plugins list pane (`.sidebar`)
 * creates a stacking context (`z-index: 1`) that would otherwise paint over
 * an in-tree overlay and leave the left nav looking undimmed / highlighted.
 */
export function PluginInstallConfirm({
  entry,
  onCancel,
  onConfirm
}: {
  entry: MarketplaceEntry;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const capabilities = pluginCapabilityLines(entry);
  return (
    <Modal
      title={`Install ${entry.title}?`}
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="btn primary" onClick={onConfirm}>
            Install with full trust
          </button>
        </>
      }
    >
      <p>
        This plugin runs in-process on the server with full trust after install.
        Host-daemon tokens stay on the server. Only continue if you trust the
        publisher.
      </p>
      {entry.description && <p>{entry.description}</p>}
      {capabilities.length > 0 && (
        <ul>
          {capabilities.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {entry.permissions && entry.permissions.length > 0 && (
        <ul>
          {entry.permissions.map((perm) => (
            <li key={perm}>{PERMISSION_LABELS[perm] ?? perm}</li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
