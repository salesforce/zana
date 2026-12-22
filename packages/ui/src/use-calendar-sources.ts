import { useEffect, useState } from 'react';
import type { CalendarAgendaClient, CalendarSource, CalendarSourceList } from './calendar-source-client.js';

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
  const [choice, setChoice] = useState(() => readSelection(preferenceKey));
  const [sources, setSources] = useState<readonly CalendarSource[] | undefined>(() => readSources(cacheKey));
  useEffect(() => {
    if (!preferenceKey) return;
    const onPreference = () => setChoice(readSelection(preferenceKey));
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === preferenceKey) onPreference();
    };
    onPreference();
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
    async function refresh(sources?: CalendarSourceList) {
      const request = ++generation;
      const next = await Promise.resolve().then(() => sources ?? client.listSources()).catch(() => undefined);
      if (next) storeSources(cacheKey, next);
      if (active && request === generation) setSources(current => next ?? current ?? []);
    }
    setSources(readSources(cacheKey));
    void refresh();
    const disconnect = client.onSourcesChanged?.(sources => void refresh(sources));
    return () => { active = false; disconnect?.(); };
  }, [cacheKey, client]);

  function select(id: string) {
    if (!sources?.some(source => source.id === id)) return;
    setChoice(id);
    if (!preferenceKey) return;
    try {
      window.localStorage.setItem(preferenceKey, id);
      window.dispatchEvent(new Event(preferencesChanged));
    } catch { /* Keep the current choice for this mount if storage is blocked. */ }
  }

  const source = sources?.find(item => item.id === (choice ?? defaultSourceId));
  return { sources, source, savedSourceUnavailable: Boolean(choice && sources && !source), select };
}
