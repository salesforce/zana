// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createPluginCalendarClient, type CalendarSourceList } from './calendar-source-client.js';
import { useCalendarSources } from './use-calendar-sources.js';

const direct = { id: 'direct', label: 'Direct connection' };
const team = { id: 'team', label: 'Team workspace' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}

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

type Plugin = { id: string; enabled: boolean; appUrl?: string; generation?: string; starting?: true; status?: string };
function catalog(list: () => Promise<Plugin[]>) {
  const subscribers = new Set<(plugins: Plugin[]) => void>();
  const bridge = {
    list: vi.fn(list),
    onChanged(listener: (plugins: Plugin[]) => void) {
      subscribers.add(listener);
      return () => subscribers.delete(listener);
    }
  };
  vi.stubGlobal('cc', { pluginApps: bridge });
  return { ...bridge, update: (plugins: Plugin[]) => subscribers.forEach(listener => listener(plugins)), subscribers };
}

it('shares one inventory and discovery across concurrent mounts and duplicate announcements', async () => {
  const plugins = [direct.id, ...Array.from({ length: 17 }, (_, i) => 'p' + i)].map(id => ({ id, enabled: true }));
  const bridge = catalog(async () => plugins);
  const gate = deferred<void>();
  const call = vi.fn(async (id: string) => { await gate.promise; return { version: 1, label: id }; });
  const client = createPluginCalendarClient(call, direct);
  const one = renderHook(() => useCalendarSources(client, direct.id));
  const two = renderHook(() => useCalendarSources(client, direct.id));
  await waitFor(() => expect(one.result.current.source).toEqual(direct));
  expect(two.result.current.source).toEqual(direct);
  expect(bridge.list).toHaveBeenCalledOnce();
  expect(call).toHaveBeenCalledTimes(8);
  await act(async () => {
    for (let i = 0; i < 3; i++) bridge.update(plugins.map(p => ({ ...p })));
  });
  expect(call).toHaveBeenCalledTimes(8);
  await act(async () => gate.resolve());
  expect(one.result.current.sources).toHaveLength(18);
  expect(two.result.current.sources).toEqual(one.result.current.sources);
  expect(call).toHaveBeenCalledTimes(17);
  one.unmount();
  two.unmount();
  expect(bridge.subscribers.size).toBe(0);
  // New settings may change a declaration without changing the catalog.
  await client.listSources();
  expect(bridge.list).toHaveBeenCalledTimes(2);
  expect(call).toHaveBeenCalledTimes(34);
});

it('drops a late inventory response and never probes a plugin removed by a newer notification', async () => {
  const gate = deferred<Plugin[]>();
  const bridge = catalog(() => gate.promise);
  const call = vi.fn(async () => ({ version: 1, label: 'Team' }));
  const client = createPluginCalendarClient(call, direct);
  const view = renderHook(() => useCalendarSources(client, direct.id, undefined, 'scope'));
  await act(async () => bridge.update([{ id: 'new', enabled: true }]));
  expect(view.result.current.sources).toEqual([{ id: 'new', label: 'Team' }]);
  await act(async () => gate.resolve([{ id: 'old', enabled: true }]));
  expect(call).toHaveBeenCalledExactlyOnceWith('new', 'desktop.calendarSource');
  expect(JSON.parse(localStorage.getItem('scope:sources')!)).toEqual([{ id: 'new', label: 'Team' }]);
});

it('supersedes previous plugin generations and never writes stale declarations or launches their next batch', async () => {
  const first = deferred<void>();
  const next = deferred<void>();
  const bridge = catalog(async () => [
    { id: direct.id, enabled: true },
    ...Array.from({ length: 15 }, (_, i) => ({ id: 'p' + i, enabled: true, appUrl: '/app.js?v=1' }))
  ]);
  const call = vi.fn(async () => {
    const old = call.mock.calls.length <= 8;
    await (old ? first : next).promise;
    return { version: 1, label: old ? 'Old' : 'New' };
  });
  const client = createPluginCalendarClient(call, direct);
  const view = renderHook(() => useCalendarSources(client, direct.id, undefined, 'catalog'));
  await waitFor(() => expect(view.result.current.source).toEqual(direct));
  expect(call).toHaveBeenCalledTimes(8);
  await act(async () => bridge.update([{ id: 'p0', enabled: true, appUrl: '/app.js?v=2' }]));
  expect(view.result.current.source).toBeUndefined();
  await act(async () => next.resolve());
  expect(view.result.current.sources).toEqual([{ id: 'p0', label: 'New' }]);
  await act(async () => first.resolve());
  expect(call).toHaveBeenCalledTimes(9);
  expect(JSON.parse(localStorage.getItem('catalog:sources')!)).toEqual(view.result.current.sources);
});

it('does not share a probe across clients or when the same plugin is replaced', async () => {
  const first = deferred<void>();
  const plugins = [{ id: 'p', enabled: true, appUrl: '/app.js?v=1' }];
  const bridge = catalog(async () => plugins);
  const call = vi.fn(async () => { await first.promise; return { version: 1, label: 'Team' }; });
  const a = createPluginCalendarClient(call);
  const b = createPluginCalendarClient(call);
  const view = renderHook(() => useCalendarSources(a, 'p'));
  const other = renderHook(() => useCalendarSources(b, 'p'));
  await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
  await act(async () => bridge.update([{ ...plugins[0], appUrl: '/app.js?v=2' }]));
  expect(call).toHaveBeenCalledTimes(4);
  await act(async () => first.resolve());
  expect(view.result.current.source?.id).toBe('p');
  expect(other.result.current.source?.id).toBe('p');
});

it('keeps the explicitly selected provider while direct discovery completes and scopes later choices', async () => {
  localStorage.setItem('selected', team.id);
  catalog(async () => [{ id: direct.id, enabled: true }, { id: team.id, enabled: true }]);
  const gate = deferred<void>();
  const call = vi.fn(async () => { await gate.promise; return { version: 1, label: team.label }; });
  const client = createPluginCalendarClient(call, direct);
  const view = renderHook(({ key }: { key?: string }) => useCalendarSources(client, direct.id, key), {
    initialProps: { key: 'selected' as string | undefined }
  });
  await waitFor(() => expect(call).toHaveBeenCalledOnce());
  expect(view.result.current.source).toBeUndefined();
  expect(view.result.current.savedSourceUnavailable).toBe(false);
  await act(async () => gate.resolve());
  expect(view.result.current.source).toEqual(team);
  view.rerender({ key: undefined });
  expect(view.result.current.source).toEqual(direct);
});

it('prevents a superseded source read from changing storage after unmount', async () => {
  const gate = deferred<readonly typeof direct[]>();
  const client = { listSources: () => gate.promise, readAgenda: vi.fn() };
  const view = renderHook(() => useCalendarSources(client, direct.id, undefined, 'session'));
  view.unmount();
  await act(async () => gate.resolve([direct]));
  expect(localStorage.getItem('session:sources')).toBeNull();
});

it('probes each activated plugin once across four startup batches and refreshes the settled catalog', async () => {
  const batch = (active: number): Plugin[] => Array.from({ length: 16 }, (_, index) => index < active
    ? { id: 'p' + index, generation: 'g' + index, enabled: true }
    : { id: 'p' + index, enabled: true, starting: true, status: 'degraded' });
  const bridge = catalog(async () => batch(4));
  const call = vi.fn(async (id: string) => ({ version: 1, label: id }));
  const client = createPluginCalendarClient(call);
  const view = renderHook(() => useCalendarSources(client, 'p15'));
  await waitFor(() => expect(view.result.current.sources).toHaveLength(4));
  expect(view.result.current.pending).toBe(true);
  expect(call).toHaveBeenCalledTimes(4);
  for (const active of [8, 12, 16]) {
    await act(async () => bridge.update(batch(active)));
    expect(view.result.current.sources).toHaveLength(active);
    expect(call).toHaveBeenCalledTimes(active);
  }
  expect(view.result.current.pending).toBe(false);
  expect(view.result.current.source?.id).toBe('p15');
  await act(async () => bridge.update(batch(16)));
  expect(call).toHaveBeenCalledTimes(32);
});

it('retries failed probes and rechecks provider availability while startup progresses', async () => {
  const active = { enabled: true, generation: 'v1' };
  const initial: Plugin[] = [
    { ...active, id: 'source' }, { ...active, id: 'transient' },
    { enabled: true, id: 'settings', starting: true }, { enabled: true, id: 'last', starting: true }
  ];
  const bridge = catalog(async () => initial);
  let fail = true;
  const rpc = vi.fn(async (id: string) => {
    if (id === 'transient' && fail) throw new Error('try later');
    return { version: 1, label: id, settingsPluginId: id === 'source' ? 'settings' : undefined };
  });
  const client = createPluginCalendarClient(rpc);
  const view = renderHook(() => useCalendarSources(client, 'source'));
  await waitFor(() => expect(view.result.current.sources).toEqual([]));
  fail = false;
  await act(async () => bridge.update(initial.map(p => p.id === 'settings' ? { ...active, id: p.id } : p)));
  expect(view.result.current.source?.settingsHref).toBe('/settings/plugins/settings');
  expect(rpc.mock.calls.filter(([id]) => id === 'source')).toHaveLength(1);
  expect(rpc.mock.calls.filter(([id]) => id === 'transient')).toHaveLength(2);
  await act(async () => bridge.update(initial.map(p => ({ ...active, id: p.id, generation: p.id === 'source' ? 'v2' : 'v1' }))));
  expect(rpc.mock.calls.filter(([id]) => id === 'source')).toHaveLength(2);
});
