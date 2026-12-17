import { usePluginCatalog, type PluginCatalog } from './usePluginCatalog.js';
import type { PluginSearch } from './PluginToolbar.js';
import { useState, type ReactNode } from 'react';
import { PluginDetailPage } from './PluginDetailPage.js';
import type { MarketplaceEntry } from '@zana-ai/zcc-domain/product';
import { product } from '../../lib/product-client.js';
import { appNavigate } from '../../lib/app-navigate.js';
import { getPluginBrowseRoutePath, getPluginDetailRoutePath } from '../../lib/route-paths.js';
import { CatalogPluginDetail } from './CatalogPluginDetail.js';
import { Marketplace, PluginInstallConfirm } from './MarketplaceView.js';

export function PluginBrowseSplit({
  pluginId,
  toolbarExtra, catalog, search
}: {
  catalog?: PluginCatalog;
  search?: PluginSearch;
  pluginId: string | null;
  toolbarExtra?: ReactNode;
}) {
  const standalone = usePluginCatalog(!catalog);
  const snapshot = catalog ?? standalone;
  const { entries, error: catalogError } = snapshot;
  const [pending, setPending] = useState<MarketplaceEntry | null>(null);
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [error, setError] = useState<Record<string, string>>({});

  const entry = pluginId ? ((entries ?? []).find((row) => row.id === pluginId) ?? null) : null;

  const close = () => {
    appNavigate(getPluginBrowseRoutePath());
  };

  const install = (target: MarketplaceEntry) => {
    setBusy((current) => ({ ...current, [target.id]: target.hasUpdate ? 'Updating…' : 'Installing…' }));
    setError((current) => ({ ...current, [target.id]: '' }));
    const source =
      target.source === 'bundled'
        ? ({ kind: 'bundled', id: target.id } as const)
        : ({ kind: 'marketplace', id: target.id } as const);
    product.extensions
      .install(source)
      .then((res) => {
        if (!res.ok) {
          setError((current) => ({ ...current, [target.id]: res.message }));
          return;
        }
        appNavigate(getPluginDetailRoutePath(target.id, { view: 'installed' }));
      })
      .catch((err) => setError((current) => ({ ...current, [target.id]: err instanceof Error ? err.message : String(err) })))
      .finally(() => setBusy((current) => { const next = { ...current }; delete next[target.id]; return next; }));
  };

  return (
    <div className="ext-plugin-workbench ext-plugin-browse" data-testid="plugin-browse-split">
      <div className="ext-plugin-collection-main" hidden={!!pluginId}>
        <Marketplace toolbarExtra={toolbarExtra} catalog={snapshot} search={search} />
        {!catalog && snapshot.catalogsDialog}
      </div>
      {pluginId ? <PluginDetailPage key={pluginId} label="Marketplace plugin" onBack={close}>
        <div data-testid="plugin-browse-side-panel">
          {entry ? <CatalogPluginDetail
            entry={entry} catalog={entries ?? []} busy={busy[entry.id]} error={error[entry.id]}
            onInstall={(next) => setPending(next)}
            onManage={() => appNavigate(getPluginDetailRoutePath(entry.id, { view: 'installed' }))}
            onOpenPlugin={(next) => appNavigate(getPluginDetailRoutePath(next.id))}
            onOpenAuthor={(author) => appNavigate(`${getPluginBrowseRoutePath()}?author=${encodeURIComponent(author)}`)}
          /> : catalogError ? <p role="alert" className="modal-error">{catalogError}</p>
            : <p role="status" className="settings-help settings-help--muted">{entries === null ? 'Loading plugin details…' : 'Plugin not found.'}</p>}
        </div>
      </PluginDetailPage> : null}
      {pending ? <PluginInstallConfirm entry={pending} onCancel={() => setPending(null)} onConfirm={() => {
        const target = pending; setPending(null); install(target);
      }} /> : null}
    </div>
  );
}
