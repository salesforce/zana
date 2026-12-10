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

export interface CalendarAgendaClient {
  listSources(): CalendarSourceList;
  onSourcesChanged?(listener: (sources?: CalendarSourceList) => void): () => void;
  readAgenda(sourceId: string, range: CalendarRange): Promise<unknown>;
  authorize?(sourceId: string): Promise<unknown>;
}

interface InstalledPlugin {
  id: string;
  enabled: boolean;
  status?: string;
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
  async function discover(installed: InstalledPlugin[]) {
    const ids = new Set(installed.filter(p => p.enabled && p.status !== 'disabled' &&
      p.status !== 'degraded' && pluginIdPattern.test(p.id)).map(p => p.id));
    const sources: CalendarSource[] = builtInSource && ids.has(builtInSource.id) ? [builtInSource] : [];
    const candidates = [...ids].filter(id => id !== builtInSource?.id);
    for (let offset = 0; offset < candidates.length; offset += 8) {
      const entries = await Promise.allSettled(candidates.slice(offset, offset + 8).map(async id => {
        const value = await callRpc(id, 'desktop.calendarSource');
        if (!value || typeof value !== 'object' || !('version' in value) || value.version !== 1 ||
            !('label' in value) || typeof value.label !== 'string' || !value.label.trim()) return;
        const settings = 'settingsPluginId' in value ? value.settingsPluginId : undefined;
        if (settings !== undefined && (typeof settings !== 'string' || !ids.has(settings))) return;
        const description = 'description' in value && typeof value.description === 'string' ? value.description.slice(0, 160) : undefined;
        return {
          id, label: value.label.trim().slice(0, 80), description,
          settingsHref: typeof settings === 'string' ? '/settings/plugins/' + encodeURIComponent(settings) : undefined
        };
      }));
      for (const entry of entries) if (entry.status === 'fulfilled' && entry.value) sources.push(entry.value);
    }
    return sources;
  }

  return {
    async listSources() {
      const bridge = desktopApps();
      return bridge ? discover(await bridge.list()) : builtInSource ? [builtInSource] : [];
    },
    onSourcesChanged: listener => desktopApps()?.onChanged(items => listener(discover(items))) ?? (() => {}),
    readAgenda: (id, range) => callRpc(id, 'desktop.calendarAgenda', range),
    authorize: id => callRpc(id, 'desktop.connect')
  };
}
