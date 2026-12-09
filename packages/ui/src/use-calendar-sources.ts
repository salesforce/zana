import { useEffect, useState } from 'react';
import type { CalendarAgendaClient, CalendarSource, CalendarSourceList } from './calendar-source-client.js';

const preferencesChanged = 'zcc-calendar-source-changed';

function readSelection(key?: string) {
  try { return key ? window.localStorage.getItem(key) ?? undefined : undefined; }
  catch { return undefined; }
}

export function useCalendarSources(client: CalendarAgendaClient, defaultSourceId?: string, preferenceKey?: string) {
  const [choice, setChoice] = useState(() => readSelection(preferenceKey));
  const [sources, setSources] = useState<readonly CalendarSource[]>();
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
      if (active && request === generation) setSources(current => next ?? current ?? []);
    }
    setSources(undefined);
    void refresh();
    const disconnect = client.onSourcesChanged?.(sources => void refresh(sources));
    return () => { active = false; disconnect?.(); };
  }, [client]);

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
