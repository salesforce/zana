import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import { product } from '../../lib/product-client.js';
import { hasDesktopBridge } from '../../lib/app-surface.js';
import { Modal } from '@/components/Modal';
import type { MarketplaceEntry } from '@zana-ai/zcc-domain/product';
import { marketplaceCatalogNeedsAutoRefresh, type MarketplaceCatalogRow } from '@zana-ai/zcc-domain';
import { catalogCountLabel, catalogErrorText, catalogFreshnessDetail, catalogKindLabel } from './marketplace-catalogs.js';
import { CatalogFreshnessPill } from './CatalogFreshnessPill.js';

/** Share one snapshot and refresh cycle across the hub, catalog and plugin details. */
export function usePluginCatalog(enabled = true) {
  const [entries, setEntries] = useState<MarketplaceEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [catalogsOpen, setCatalogsOpen] = useState(false);
  const [catalogs, setCatalogs] = useState<MarketplaceCatalogRow[] | null>(null);
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [catalogBusy, setCatalogBusy] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [refreshingSources, setRefreshingSources] = useState<ReadonlySet<string>>(() => new Set());
  const [clock, setClock] = useState(() => Date.now());
  const refreshingRef = useRef(new Set<string>());
  const autoRefreshed = useRef(false);
  const refresh = useCallback(() => {
    if (!hasDesktopBridge()) { setEntries([]); return; }
    setError(null);
    product.extensions
      .marketplaceList()
      .then((res) => {
        if (res.ok) setEntries(res.value);
        else {
          setError(res.message);
          setEntries([]);
        }
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Could not load plugin details');
        setEntries([]);
      });
  }, []);

  const refreshCatalogs = useCallback(() => {
    if (!product.marketplaces) return;
    product.marketplaces.list()
      .then((rows) => { setCatalogs(Array.isArray(rows) ? rows : []); setCatalogRevision((revision) => revision + 1); })
      .catch(() => setCatalogs([]));
  }, []);

  /** Refresh catalog sources a few at a time; failures land on each row's lastError. */
  const refreshSources = useCallback(async (sources: string[]) => {
    const todo = sources.filter((source) => !refreshingRef.current.has(source));
    if (todo.length === 0) return;
    for (const source of todo) refreshingRef.current.add(source);
    setRefreshingSources(new Set(refreshingRef.current));
    let index = 0;
    await Promise.all(Array.from({ length: Math.min(3, todo.length) }, async () => {
      while (index < todo.length) {
        const source = todo[index++]!;
        await Promise.resolve().then(() => product.marketplaces.refresh(source)).catch(() => undefined);
        refreshingRef.current.delete(source);
        setRefreshingSources(new Set(refreshingRef.current));
      }
    }));
    setClock(Date.now());
    refreshCatalogs();
    refresh();
  }, [refresh, refreshCatalogs]);

  // Stale-while-revalidate: once per visit, quietly refresh sources that are out of date.
  // Failed sources respect a backoff so a rate-limited catalog is not hammered on every open.
  useEffect(() => {
    if (autoRefreshed.current || !catalogs || catalogs.length === 0) return;
    autoRefreshed.current = true;
    const at = Date.now();
    const due = catalogs.filter((row) => marketplaceCatalogNeedsAutoRefresh(row, at)).map((row) => row.source);
    if (due.length) void refreshSources(due);
  }, [catalogs, refreshSources]);

  useEffect(() => {
    if (!enabled) return;
    const timer = window.setInterval(() => setClock(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    refresh();
    refreshCatalogs();
    const offExt = product.extensions.onChanged(() => refresh());
    const offApps = product.pluginApps?.onChanged?.(() => {
      refresh();
      refreshCatalogs();
    }) ?? (() => {});
    // Background git.soma seed can finish after first paint.
    const later = window.setTimeout(() => {
      refresh();
      refreshCatalogs();
    }, 2_000);
    const last = window.setTimeout(() => {
      refresh();
      refreshCatalogs();
    }, 9_000);
    return () => {
      offExt();
      offApps();
      window.clearTimeout(later);
      window.clearTimeout(last);
    };
  }, [enabled, refresh, refreshCatalogs]);
  const runCatalogAction = async (label: string, work: () => Promise<unknown>) => {
    setCatalogBusy(label);
    setCatalogError(null);
    try {
      await work();
      refreshCatalogs();
      refresh();
    } catch (err) {
      setCatalogError(err instanceof Error ? err.message : String(err));
    } finally {
      setCatalogBusy(null);
    }
  };

  const catalogsDialog = (
    catalogsOpen ? <Modal title="Manage marketplaces" onClose={() => setCatalogsOpen(false)}>
      <div className="ext-market-catalogs" data-testid="marketplace-catalogs">

        <p className="settings-help">Plugins install only from these approved catalogs. Refresh a source to check for new entries.</p>
        {catalogError && <p className="modal-error">{catalogError}</p>}
        {catalogs && catalogs.length > 0 && (
          <ul className="ext-market-catalog-list">
            {catalogs.map((row) => {
              const catalogErr = catalogErrorText(row);
              return (
                <li key={row.source} className="ext-market-catalog-row">
                  <div className="ext-market-catalog-body">
                    <div className="ext-market-catalog-head">
                      <span className="ext-market-catalog-name">{row.displayName}</span>
                      <span className="ext-market-item-source">{catalogKindLabel(row.sourceKind)}</span>
                      {row.official && (
                        <span className="ext-market-item-source ext-market-item-source--official">
                          Official
                        </span>
                      )}
                      <span className="ext-market-catalog-count">{catalogCountLabel(row)}</span>
                    </div>
                    <p className="ext-market-catalog-source">{row.source}</p>
                    {catalogErr ? <p className="modal-error">{catalogErr}</p> : <p className="ext-market-catalog-fresh">{catalogFreshnessDetail(row, clock)}</p>}
                  </div>
                  <div className="ext-market-catalog-actions">
                    <button
                      type="button"
                      className="settings-btn"
                      disabled={catalogBusy !== null || refreshingSources.has(row.source)}
                      onClick={() => void refreshSources([row.source])}
                    >
                      <RefreshCw size={14} className={refreshingSources.has(row.source) ? 'ext-spin' : undefined} />
                      Refresh
                    </button>
                    <button
                      type="button"
                      className="settings-btn"
                      disabled={row.official || catalogBusy !== null}
                      title={row.official ? 'Official catalogs cannot be removed' : 'Remove catalog'}
                      onClick={() =>
                        void runCatalogAction('Removing…', () => product.marketplaces.remove(row.source))
                      }
                    >
                      <Trash2 size={14} />
                      Remove
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Modal> : null
  );

  const sources = <CatalogFreshnessPill catalogs={catalogs ?? []} refreshing={refreshingSources}
    now={clock} onRefresh={refreshSources} onManage={() => setCatalogsOpen(true)} />;
  return { entries, setEntries, error, refresh, catalogs, catalogRevision, sources, catalogsDialog, setCatalogsOpen };
}

export type PluginCatalog = ReturnType<typeof usePluginCatalog>;
