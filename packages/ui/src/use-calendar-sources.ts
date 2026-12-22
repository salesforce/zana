import { useEffect, useState } from 'react';
import type { CalendarAgendaClient, CalendarSource, CalendarSourceInventory, CalendarSourceList } from './calendar-source-client.js';

const preferencesChanged = 'zcc-calendar-source-changed';

function readSelection(key?: string) {
  try { return key ? window.localStorage.getItem(key) ?? undefined : undefined; }
  catch { return undefined; }
}

function readSources(key?: string): readonly CalendarSource[] | undefined {
  try {
    const value = key ? JSON.parse(window.localStorage.getItem(key + ':sources') ?? 'null') as unknown : undefined;
    return Array.isArray(value) ? value.filter((item): item is CalendarSource =>
      item && typeof item.id === 'string' && typeof item.label === 'string') : undefined;
  } catch { return undefined; }
}

function storeSources(key: string | undefined, sources: readonly CalendarSource[]) {
  if (!key) return;
  try { window.localStorage.setItem(key + ':sources', JSON.stringify(sources)); }
  catch { /* Caching is best-effort. */ }
}

/** `cacheKey` seeds the last discovered sources so a cached agenda can render before discovery finishes. */
export function useCalendarSources(client: CalendarAgendaClient, defaultSourceId?: string, preferenceKey?: string, cacheKey?: string) {
  const [selection, setSelection] = useState(() => ({ key: preferenceKey, id: readSelection(preferenceKey) }));
  const choice = selection.key === preferenceKey ? selection.id : readSelection(preferenceKey);
  const [snapshot, setSnapshot] = useState<{
    client: CalendarAgendaClient;
    cacheKey?: string;
    sources?: readonly CalendarSource[];
    inventory?: CalendarSourceInventory;
    confirmed?: CalendarSourceInventory;
    loading: boolean;
  }>(() => ({ client, cacheKey, sources: readSources(cacheKey), loading: true }));
  // Do not spend a render using the previous client's source or cache scope.
  const current = snapshot.client === client && snapshot.cacheKey === cacheKey ? snapshot : undefined;
  const sources = current?.sources;
  useEffect(() => {
    const onPreference = () => {
      const id = readSelection(preferenceKey);
      setSelection(previous => previous.key === preferenceKey && previous.id === id ? previous : { key: preferenceKey, id });
    };
    onPreference();
    if (!preferenceKey) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === preferenceKey) onPreference();
    };
    window.addEventListener(preferencesChanged, onPreference);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(preferencesChanged, onPreference);
      window.removeEventListener('storage', onStorage);
    };
  }, [preferenceKey]);

  useEffect(() => {
    let generation = 0;
    let active = true;
    let catalog: CalendarSourceInventory | undefined;
    async function refresh(known?: CalendarSourceList, inventory?: CalendarSourceInventory) {
      const request = ++generation;
      const onInventory = (inventory: CalendarSourceInventory) => {
        if (!active || request !== generation) return;
        catalog = inventory;
        setSnapshot(previous => previous.inventory === inventory ? previous : {
          ...previous, inventory, loading: true,
          sources: previous.sources?.filter(item => inventory.enabled.has(item.id) || inventory.starting.has(item.id))
        });
      };
      if (inventory) onInventory(inventory);
      let next: readonly CalendarSource[] | undefined;
      try { next = await (known ?? client.listSources(onInventory)); }
      catch { /* Retain the last valid catalog on temporary transport errors. */ }
      if (!active || request !== generation) return;
      const confirmed = catalog;
      if (next && confirmed?.starting.size) {
        const pending = readSources(cacheKey)?.filter(item => confirmed.starting.has(item.id)) ?? [];
        next = [...next, ...pending];
      }
      if (next) storeSources(cacheKey, next);
      setSnapshot(previous => ({
        ...previous, confirmed, loading: false, sources: next ?? previous.sources ?? []
      }));
    }
    setSnapshot(previous => previous.client === client && previous.cacheKey === cacheKey
      ? previous : { client, cacheKey, sources: readSources(cacheKey), loading: true });
    void refresh();
    const disconnect = client.onSourcesChanged?.((next, inventory) => void refresh(next, inventory));
    return () => { active = false; disconnect?.(); };
  }, [cacheKey, client]);

  function select(id: string) {
    if (!sources?.some(source => source.id === id)) return;
    setSelection({ key: preferenceKey, id });
    if (!preferenceKey) return;
    try {
      window.localStorage.setItem(preferenceKey, id);
      window.dispatchEvent(new Event(preferencesChanged));
    } catch { /* Keep the current choice for this mount if storage is blocked. */ }
  }

  const selected = choice ?? defaultSourceId;
  const direct = current?.inventory?.direct;
  const source = selected && direct?.id === selected ? direct : sources?.find(item => item.id === selected);
  const inventory = current?.inventory;
  const sourceRevision = selected ? inventory?.revisions.get(selected) : undefined;
  const validFrom = selected ? inventory?.validFrom.get(selected) : undefined;
  // A saved choice stays selected during partial discovery. Never silently
  // route an unknown choice to the default provider or probe an inactive one.
  const pending = Boolean(selected && (
    inventory?.starting.has(selected) ||
    (client.requiresInventory && current?.loading && (!inventory ||
      (inventory.enabled.has(selected) && direct?.id !== selected && current.confirmed?.revisions.get(selected) !== sourceRevision)))
  ));
  return { sources, source, sourceRevision, validFrom, pending, savedSourceUnavailable: Boolean(choice && sources && !source && !pending), select };
}
