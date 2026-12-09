// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createPluginCalendarClient, type CalendarSourceList } from './calendar-source-client.js';
import { useCalendarSources } from './use-calendar-sources.js';

const direct = { id: 'direct', label: 'Direct connection' };
const team = { id: 'team', label: 'Team workspace' };

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('discovers enabled source plugins, rejects invalid metadata, and refreshes when plugins change', async () => {
  const variants: Record<string, unknown> = {
    team: { version: 1, label: ' Team workspace ', description: 'Company calendar', settingsPluginId: 'suite' },
    independent: { version: 1, label: 'Personal calendar' },
    suite: undefined,
    primitive: 'source',
    missingVersion: { label: 'No version' },
    version: { version: 2, label: 'Wrong version' },
    missingLabel: { version: 1 },
    labelType: { version: 1, label: 12 },
    blank: { version: 1, label: '  ' },
    wrongSettings: { version: 1, label: 'Bad settings', settingsPluginId: 12 },
    missingSettings: { version: 1, label: 'Unknown settings', settingsPluginId: 'absent' },
  };
  const call = vi.fn(async (plugin: string, method: string, _args?: unknown) => {
    if (plugin === 'throws') throw new Error('Unavailable');
    return method === 'desktop.calendarSource' ? variants[plugin] : { state: 'connected' };
  });
  type Installed = { id: string; enabled: boolean; status?: string };
  const enabled = (id: string): Installed => ({ id, enabled: true });
  const off = vi.fn();
  let update!: (rows: Installed[]) => void;
  vi.stubGlobal('cc', { pluginApps: {
    list: async () => [
      enabled('direct'), ...Object.keys(variants).map(enabled), enabled('throws'),
      { id: 'inactive', enabled: false }, { ...enabled('disabled'), status: 'disabled' },
      { ...enabled('degraded'), status: 'degraded' }, enabled('invalid id')
    ],
    onChanged: (listener: typeof update) => { update = listener; return off; }
  } });
  const client = createPluginCalendarClient(call, direct);
  await expect(client.listSources()).resolves.toEqual([
    direct, { ...team, description: 'Company calendar', settingsHref: '/settings/plugins/suite' },
    { id: 'independent', label: 'Personal calendar' }
  ]);
  for (const id of ['direct', 'inactive', 'disabled', 'degraded', 'invalid id']) {
    expect(call).not.toHaveBeenCalledWith(id, 'desktop.calendarSource');
  }
  const changed = vi.fn<(sources?: CalendarSourceList) => void>();
  const unsubscribe = client.onSourcesChanged!(changed);
  update([enabled('team'), enabled('independent')]);
  await expect(changed.mock.calls[0]?.[0]).resolves.toEqual([{ id: 'independent', label: 'Personal calendar' }]);
  const range = { start: 0, end: 3_600_000 };
  await client.readAgenda('team', range);
  await client.authorize!('team');
  expect(call).toHaveBeenCalledWith('team', 'desktop.calendarAgenda', range);
  expect(call).toHaveBeenCalledWith('team', 'desktop.connect');
  unsubscribe();
  expect(off).toHaveBeenCalledOnce();
});

it('uses the built-in source in clients without a desktop plugin bridge', async () => {
  const withDirect = createPluginCalendarClient(vi.fn(), direct);
  const withoutDirect = createPluginCalendarClient(vi.fn());
  await expect(withDirect.listSources()).resolves.toEqual([direct]);
  await expect(withoutDirect.listSources()).resolves.toEqual([]);
  expect(withDirect.onSourcesChanged!(vi.fn())).toBeTypeOf('function');
});

it('honors saved and cross-window source choices, including when a provider disappears', async () => {
  const preference = 'test:calendar-source';
  let refresh!: (sources?: CalendarSourceList) => void;
  const disconnect = vi.fn();
  const listSources = vi.fn(async () => [direct, team]);
  const client = {
    listSources,
    onSourcesChanged: (listener: typeof refresh) => { refresh = listener; return disconnect; },
    readAgenda: vi.fn(),
  };
  const hook = renderHook(() => useCalendarSources(client, direct.id, preference));
  await waitFor(() => expect(hook.result.current.source).toEqual(direct));
  act(() => hook.result.current.select('missing'));
  expect(hook.result.current.source).toEqual(direct);
  localStorage.setItem(preference, team.id);
  act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated' })));
  expect(hook.result.current.source).toEqual(direct);
  act(() => window.dispatchEvent(new StorageEvent('storage', { key: preference })));
  expect(hook.result.current.source).toEqual(team);
  listSources.mockRejectedValueOnce(new Error('Desktop unavailable'));
  await act(async () => refresh());
  expect(hook.result.current.source).toEqual(team);
  await act(async () => refresh([direct]));
  expect(hook.result.current.savedSourceUnavailable).toBe(true);
  act(() => hook.result.current.select(direct.id));
  expect(hook.result.current.source).toEqual(direct);
  hook.unmount();
  expect(disconnect).toHaveBeenCalledOnce();
  const ephemeral = renderHook(() => useCalendarSources(client, direct.id));
  await waitFor(() => expect(ephemeral.result.current.sources).toHaveLength(2));
  act(() => ephemeral.result.current.select(team.id));
  expect(ephemeral.result.current.source).toEqual(team);
  expect(localStorage.getItem(preference)).toBe(direct.id);
});
