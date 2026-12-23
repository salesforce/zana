export interface CalendarSource {
  id: string;
  label: string;
  description?: string;
  settingsHref?: string;
}

export interface CalendarRange {
  /** Unix milliseconds, inclusive start and exclusive end. */
  start: number;
  end: number;
}

export type CalendarSourceList = readonly CalendarSource[] | Promise<readonly CalendarSource[]>;

/** A built-in source is usable as soon as the desktop confirms it is enabled. */
export interface CalendarSourceInventory {
  enabled: ReadonlySet<string>;
  /** Enabled plugins awaiting activation. Their cached declarations are provisional. */
  starting: ReadonlySet<string>;
  /** Opaque generation per active source, including plugins with no renderer entry. */
  revisions: ReadonlyMap<string, string>;
  /** Empty at cold boot. A live replacement invalidates older snapshots. */
  validFrom: ReadonlyMap<string, number>;
  direct?: CalendarSource;
}

export interface CalendarAgendaClient {
  /** Cached desktop sources can paint immediately, but RPCs require the live inventory. */
  requiresInventory?: boolean;
  listSources(onInventory?: (inventory: CalendarSourceInventory) => void): CalendarSourceList;
  onSourcesChanged?(listener: (sources?: CalendarSourceList, inventory?: CalendarSourceInventory) => void): () => void;
  readAgenda(sourceId: string, range: CalendarRange): Promise<unknown>;
  authorize?(sourceId: string): Promise<unknown>;
}

interface InstalledPlugin {
  id: string;
  enabled: boolean;
  status?: string;
  /** The desktop versions app URLs on replacement. Older bridges can omit them. */
  appUrl?: string | null;
  generation?: string;
  starting?: true;
}

interface DesktopPluginApps {
  list(): Promise<InstalledPlugin[]>;
  onChanged(listener: (installed: InstalledPlugin[]) => void): () => void;
}

const pluginIdPattern = /^[a-z0-9][a-z0-9._-]{0,159}$/i;

function desktopApps() {
  return (globalThis as { window?: Window & { cc?: { pluginApps?: DesktopPluginApps } } }).window?.cc?.pluginApps;
}

/** Bridge to installed plugins that implement the owner-desktop Calendar source contract. */
export function createPluginCalendarClient(
  callRpc: (pluginId: string, method: string, args?: unknown) => Promise<unknown>,
  builtInSource?: CalendarSource
): CalendarAgendaClient {
  interface Discovery {
    key: string;
    inventory: CalendarSourceInventory;
    result: Promise<CalendarSource[]>;
    settled: boolean;
  }
  let latest: Discovery | undefined;
  let listing: Promise<Discovery> | undefined;

  async function declaration(id: string) {
    const value = await callRpc(id, 'desktop.calendarSource');
    if (!value || typeof value !== 'object' || !('version' in value) || value.version !== 1 ||
        !('label' in value) || typeof value.label !== 'string' || !value.label.trim()) return;
    const settings = 'settingsPluginId' in value ? value.settingsPluginId : undefined;
    if (settings !== undefined && (typeof settings !== 'string' || !pluginIdPattern.test(settings))) return;
    const description = 'description' in value && typeof value.description === 'string' ? value.description.slice(0, 160) : undefined;
    return { label: value.label.trim().slice(0, 80), description, settings };
  }

  // Carry only bounded declaration data across progressive activation batches.
  // Never retain a failed attempt or cache agenda events in this adapter.
  const startupProbes = new Map<string, ReturnType<typeof declaration>>();
  async function probe(inventory: CalendarSourceInventory, versioned: Set<string>): Promise<CalendarSource[]> {
    const { enabled: ids, direct } = inventory;
    const sources: CalendarSource[] = direct ? [direct] : [];
    const candidates = [...ids].filter(id => id !== builtInSource?.id);
    for (let offset = 0; offset < candidates.length; offset += 8) {
      // Stop issuing RPCs for an obsolete catalog. Its consumers have already
      // received the replacement inventory through onSourcesChanged.
      if (latest?.inventory !== inventory) break;
      const entries = await Promise.allSettled(candidates.slice(offset, offset + 8).map(async id => {
        let pending = startupProbes.get(id);
        if (!pending) {
          pending = declaration(id);
          if (inventory.starting.size && versioned.has(id)) {
            startupProbes.set(id, pending);
            void pending.catch(() => { if (startupProbes.get(id) === pending) startupProbes.delete(id); });
          }
        }
        const value = await pending;
        // A settings provider can disappear or become ready in the next batch.
        if (!value || (value.settings && !ids.has(value.settings))) return;
        return {
          id, label: value.label, description: value.description,
          settingsHref: value.settings ? '/settings/plugins/' + encodeURIComponent(value.settings) : undefined
        };
      }));
      for (const entry of entries) if (entry.status === 'fulfilled' && entry.value) sources.push(entry.value);
    }
    return latest && latest.inventory !== inventory ? latest.result : sources;
  }

  function discover(installed: InstalledPlugin[]) {
    const starting = new Set<string>();
    const versioned = new Set<string>();
    const revisions = new Map<string, string>();
    for (const plugin of installed) {
      if (!plugin.enabled || !pluginIdPattern.test(plugin.id) || plugin.status === 'disabled') continue;
      // An enabled plugin can be marked degraded until its worker starts.
      if (plugin.starting) starting.add(plugin.id);
      else if (plugin.status !== 'degraded') {
        if (plugin.generation) versioned.add(plugin.id);
        revisions.set(plugin.id, JSON.stringify([plugin.status, plugin.appUrl, plugin.generation]));
      }
    }
    const key = JSON.stringify([[...revisions], [...starting]]);
    // Only share outstanding work. A later refresh can reflect a settings or
    // account change even when the plugin inventory looks identical.
    if (latest && !latest.settled && latest.key === key) return latest;
    const enabled = new Set(revisions.keys());
    const direct = builtInSource && enabled.has(builtInSource.id) ? builtInSource : undefined;
    const previous = latest?.inventory;
    // An unchanged notification after settlement can be a settings update.
    // Reuse probes only when a new activation batch actually made progress.
    const progressed = previous && [...previous.starting].some(id => !starting.has(id));
    for (const id of startupProbes.keys()) {
      if (!progressed || !versioned.has(id) || revisions.get(id) !== previous.revisions.get(id)) startupProbes.delete(id);
    }
    const validFrom = new Map<string, number>();
    if (previous) {
      // A pending initial activation does not revoke a saved source. During
      // a reload, retain the previous identity until its successor is known.
      for (const id of starting) {
        const prior = previous.revisions.get(id);
        if (prior !== undefined) revisions.set(id, prior);
      }
      for (const [id, version] of revisions) {
        const prior = previous.revisions.get(id);
        if (prior === version) {
          const since = previous.validFrom.get(id);
          if (since !== undefined) validFrom.set(id, since);
        } else if (prior !== undefined || !previous.starting.has(id)) {
          validFrom.set(id, Date.now());
        }
      }
    }
    const inventory = { enabled, starting, direct, revisions, validFrom };
    const result = Promise.resolve().then(() => probe(inventory, versioned)).finally(() => {
      run.settled = true;
      if (latest === run && !starting.size) startupProbes.clear();
    });
    const run: Discovery = { key, inventory, result, settled: false };
    latest = run;
    return run;
  }

  return {
    requiresInventory: true,
    async listSources(onInventory) {
      const bridge = desktopApps();
      if (!bridge) return builtInSource ? [builtInSource] : [];
      if (!listing) {
        const before = latest;
        // A pushed inventory is newer than a list request it overtook.
        const pending = bridge.list().then(rows => latest && latest !== before ? latest : discover(rows))
          .finally(() => { if (listing === pending) listing = undefined; });
        listing = pending;
      }
      const run = await listing;
      onInventory?.(run.inventory);
      return run.result;
    },
    onSourcesChanged: listener => desktopApps()?.onChanged(items => {
      const run = discover(items);
      listener(run.result, run.inventory);
    }) ?? (() => {}),
    readAgenda: (id, range) => callRpc(id, 'desktop.calendarAgenda', range),
    authorize: id => callRpc(id, 'desktop.connect')
  };
}
