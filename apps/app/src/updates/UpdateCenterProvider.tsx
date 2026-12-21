import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { ProviderCliStatusResponse } from '@zana-ai/zcc-contracts/host-rpc';
import { UpdateBadgeContext } from '../components/sidebar/SidebarUpdatesBadge.js';
import { useHosts } from '../hooks/useHosts.js';
import { hasDesktopBridge } from '../lib/app-surface.js';
import { product } from '../lib/product-client.js';
import { isScopedWindow } from '../lib/windowScope.js';
import { usePluginAppModules } from '../plugins/plugin-app-loader.js';
import { useUpdates } from '../store.js';
import { installProviderCliOnMachine, orderedProviderCliRows } from '../views/settings/machine-provider-clis.js';

const HIDDEN_KEY = 'updates.hidden-versions.v1';
function readHidden(): string[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]');
    return Array.isArray(data) ? data.filter(key => typeof key === 'string') : [];
  } catch { return []; }
}

// The roster also emits heartbeats. Only a change in connected IDs warrants new CLI probes.
function useCliInventory() {
  const hosts = useHosts().filter(host => host.status === 'connected');
  const signature = JSON.stringify(hosts.map(host => host.id).sort());
  const [reports, setReports] = useState<Record<string, ProviderCliStatusResponse | null>>({});
  const request = useRef(0);
  const roster = useRef(signature);
  const refresh = useCallback(async () => {
    const generation = ++request.current;
    // An installation can outlive the roster it started on.
    const ids: string[] = JSON.parse(roster.current);
    const next: Record<string, ProviderCliStatusResponse | null> = {};
    // Bound concurrent host RPCs and ignore results from superseded rosters.
    await Promise.all(Array.from({ length: Math.min(ids.length, 4) }, async () => {
      while (ids.length && generation === request.current) {
        const id = ids.pop()!;
        next[id] = await product.hosts.providerCliStatus(id).catch(() => null);
      }
    }));
    if (generation === request.current) setReports(next);
  }, []);

  useEffect(() => {
    roster.current = signature;
    void refresh();
    const timer = window.setInterval(() => void refresh(), 6 * 60 * 60 * 1000);
    return () => { request.current++; roster.current = '[]'; window.clearInterval(timer); };
  }, [refresh, signature]);

  const rows = hosts.flatMap(host => orderedProviderCliRows(reports[host.id] ?? undefined)
    .filter(({ status }) => status.installed && (status.needsUpdate || status.installAction?.kind === 'update'))
    .map(row => ({ ...row, host, key: JSON.stringify([host.id, row.provider, row.status.latestVersion]) })));
  return {
    rows, refresh, connected: hosts.length,
    loading: hosts.some(host => reports[host.id] === undefined),
    failed: hosts.filter(host => reports[host.id] === null).map(host => host.name)
  };
}

type Tool = ReturnType<typeof useCliInventory>['rows'][number];

function useInventory() {
  const app = useUpdates(state => state.status);
  const cli = useCliInventory();
  const entries = usePluginAppModules(state => state.entries);
  const plugins = entries.filter(row => row.availableVersion?.trim());
  const issues = entries.filter(row => ['unavailable', 'incompatible'].includes(row.updateCheck?.outcome ?? ''));
  const [hidden, setHidden] = useState(readHidden);
  const [current, setCurrent] = useState(new Map<string, { current: string; available: string }>());
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const desktop = hasDesktopBridge();
  const appPending = desktop && ['available', 'downloaded', 'downloading'].includes(app.kind);
  const keys = [
    ...(appPending ? ['app:' + app.version] : []),
    ...plugins.map(row => JSON.stringify(['plugin', row.id, row.availableVersion])),
    ...cli.rows.map(row => 'cli:' + row.key)
  ];
  const muted = keys.length > 0 && keys.every(key => hidden.includes(key));
  const toggleBadge = () => {
    const next = muted ? [] : keys;
    setHidden(next);
    try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(next)); } catch { /* In-memory dismissal still works. */ }
  };

  // Keep running jobs and failures visible when the user leaves and reopens Settings.
  const running = useRef(false);
  const run = async (key: string, action: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(key);
    setErrors([]);
    setMessage('');
    try { await action(); }
    catch (error) { setErrors([error instanceof Error ? error.message : 'Update failed. Try again.']); }
    finally { running.current = false; setBusy(''); }
  };

  const check = (includeApp = true) => run('check', async () => {
    const checkApp = includeApp && desktop && !appPending && app.kind !== 'checking' && app.kind !== 'disabled';
    const [sources, release] = await Promise.allSettled([
      product.pluginApps.checkUpdates(),
      checkApp ? product.updates.check() : Promise.resolve(),
      cli.refresh()
    ]);
    if (sources.status === 'fulfilled') setCurrent(new Map(sources.value.map(row => [row.id, row])));
    setErrors([
      ...(sources.status === 'rejected' ? ['Could not check for plugin updates.'] : []),
      ...(release.status === 'rejected' ? ['Could not check for Zana updates.'] : [])
    ]);
  });

  const updatePlugins = (id?: string) => run(id ? 'plugin:' + id : 'plugins', async () => {
    if (id) {
      const result = await product.pluginApps.applyUpdate(id);
      if (!result.ok) throw new Error(result.message || 'Plugin update failed.');
      setMessage('1 plugin updated');
    } else {
      const result = await product.pluginApps.applyAllUpdates();
      if (!result.ok) throw new Error(result.message || 'Plugin updates failed.');
      const { updated, failed } = result.value;
      setErrors(failed.map(row => row.id + ' — ' + row.message));
      setMessage(`${updated.length} plugin${updated.length === 1 ? '' : 's'} updated`);
    }
  });

  const updateTools = (tools: Tool[]) => run('tools', async () => {
    const failures: string[] = [];
    for (const tool of tools) {
      setBusy('cli:' + tool.key);
      const outcome = await installProviderCliOnMachine({
        hostId: tool.host.id, provider: tool.provider, actionKind: 'update', install: product.hosts.installProviderCli
      });
      if (!outcome.ok) failures.push(`${tool.status.displayName} on ${tool.host.name} — ${outcome.message}`);
    }
    setErrors(failures);
    const count = tools.length - failures.length;
    setMessage(`${count} CLI tool${count === 1 ? '' : 's'} updated`);
    await cli.refresh();
  });

  return { desktop, app, cli, plugins, issues, current, busy, errors, message, count: keys.length, muted,
    toggleBadge, check, updatePlugins, updateTools };
}

const InventoryContext = createContext<ReturnType<typeof useInventory> | null>(null);
export function useUpdateCenter() { return useContext(InventoryContext); }

export function UpdateCenterProvider({ children }: { children: ReactNode }) {
  const inventory = useInventory();
  const busy = inventory.app.kind === 'downloading' || (!!inventory.busy && inventory.busy !== 'check');
  const scoped = isScopedWindow();
  const hidden = inventory.muted || scoped;
  return <InventoryContext.Provider value={inventory}>
    <UpdateBadgeContext.Provider value={{
      count: hidden ? 0 : inventory.count,
      pluginCount: hidden ? 0 : inventory.plugins.length,
      busy: busy && !scoped
    }}>
      {children}
    </UpdateBadgeContext.Provider>
  </InventoryContext.Provider>;
}
