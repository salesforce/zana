// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CalendarAgenda, createPluginCalendarClient, type CalendarAgendaClient, type CalendarAgendaSupplement } from './calendar-agenda.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}

afterEach(() => {
  cleanup();
  window.localStorage.removeItem('test-calendar-source');
  vi.unstubAllGlobals();
});

it.each([['timeline', 'timeline'], ['list', 'rows']] as const)('shows a %s stencil until its agenda arrives', async (presentation, variant) => {
  let finish!: (result: Awaited<ReturnType<CalendarAgendaClient['readAgenda']>>) => void;
  const client: CalendarAgendaClient = {
    listSources: () => [{ id: 'team', label: 'Team schedule' }],
    readAgenda: () => new Promise(resolve => { finish = resolve; })
  };
  render(<CalendarAgenda client={client} defaultSourceId="team" serviceName="Team calendar" presentation={presentation} />);
  const status = (await screen.findByText('Loading Team calendar…')).closest('[role="status"]');
  expect(status?.getAttribute('data-variant')).toBe(variant);
  expect(status?.querySelectorAll('[aria-hidden] .zcc-cockpit-stencil-row')).toHaveLength(3);
  await waitFor(() => expect(finish).toBeTypeOf('function'));
  await act(async () => { finish({ state: 'connected', items: [] }); });
  await screen.findByText('No events today.');
  expect(screen.queryByText('Loading Team calendar…')).toBeNull();
});

it('shows events from a custom source with the shared timeline and details', async () => {
  const readAgenda = vi.fn<CalendarAgendaClient['readAgenda']>(async (_id, { start }) => ({
    state: 'connected',
    items: [
      { id: 'first', title: 'Team stand-up', when: new Date(start + 9 * 3_600_000).toISOString(), allDay: false,
        href: 'https://calendar.example.test/event', meetingHref: 'https://meet.example.test/stand-up',
        location: 'Room 3', description: 'Review open issues.' }
    ]
  }));
  const client: CalendarAgendaClient = { listSources: () => [{ id: 'team', label: 'Team schedule' }], readAgenda };
  render(<CalendarAgenda client={client} serviceName="Team calendar" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Calendar source' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Team schedule' }));
  const meeting = await screen.findByRole('button', { name: /^Team stand-up/ });
  expect(readAgenda).toHaveBeenLastCalledWith('team', {
    start: expect.any(Number), end: expect.any(Number)
  });
  expect(meeting.style.height).toBe('24px');
  expect(meeting.getAttribute('data-compact')).toBe('true');
  fireEvent.click(meeting);
  const details = within(screen.getByRole('dialog', { name: 'Team stand-up' }));
  expect(details.getByText(/ · Team calendar$/)).toBeTruthy();
  expect(details.getByText('Room 3')).toBeTruthy();
  expect(details.getByText('Review open issues.')).toBeTruthy();
  expect(details.getByRole('link', { name: 'Join meeting' }).getAttribute('href')).toBe('https://meet.example.test/stand-up');
  expect(details.getByRole('link', { name: 'Open in Team calendar' }).getAttribute('href')).toBe('https://calendar.example.test/event');
  fireEvent.click(details.getByRole('button', { name: 'Close event details' }));
  await waitFor(() => expect(document.activeElement).toBe(meeting));
});

it('uses the client connection state for providers without an authorization action', async () => {
  const client: CalendarAgendaClient = {
    listSources: () => [{ id: 'team', label: 'Team schedule' }],
    readAgenda: async () => ({ state: 'expired' })
  };
  render(<CalendarAgenda client={client} defaultSourceId="team" serviceName="Team calendar" />);
  expect(await screen.findByText('Team calendar requires a connection.')).toBeTruthy();
});

it('lets a client provide settings for an unavailable account', async () => {
  const client: CalendarAgendaClient = {
    listSources: () => [{ id: 'team', label: 'Team schedule', settingsHref: '/settings/calendar' }],
    readAgenda: async () => { throw new Error('Unavailable'); }
  };
  render(<CalendarAgenda client={client} defaultSourceId="team" />);
  expect((await screen.findByRole('link', { name: 'Open connection settings' })).getAttribute('href')).toBe('/settings/calendar');
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
});

it('jumps back to today and scrolls to the current time even on an empty day', async () => {
  const time = new Date(2026, 11, 8, 11, 40).getTime();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(time);
  const readAgenda = vi.fn<CalendarAgendaClient['readAgenda']>(async () => ({ state: 'connected', items: [] }));
  const client: CalendarAgendaClient = { listSources: () => [{ id: 'team', label: 'Team schedule' }], readAgenda };
  try {
    render(<CalendarAgenda client={client} defaultSourceId="team" />);
    await screen.findByText('No events today.');
    fireEvent.click(screen.getByRole('button', { name: 'Previous week' }));
    await screen.findByText('No events on this day.');
    fireEvent.click(screen.getByRole('button', { name: 'Now' }));
    const timeline = await screen.findByRole('region', { name: 'Day timeline' });
    expect(screen.getByRole('heading', { name: 'Today’s agenda' })).toBeTruthy();
    expect(readAgenda).toHaveBeenLastCalledWith('team', {
      start: new Date(2026, 11, 8).getTime(),
      end: new Date(2026, 11, 9).getTime()
    });
    expect(timeline.scrollTop).toBeGreaterThan(0);
    timeline.scrollTop = 0;
    fireEvent.click(screen.getByRole('button', { name: 'Now' }));
    expect(timeline.scrollTop).toBeGreaterThan(0);
  } finally {
    clock.mockRestore();
  }
});

it('combines independent sources on one day and can hide the primary without changing its saved choice', async () => {
  const meeting = (start: number, title: string) =>
    ({ id: 'same-id', title, when: new Date(start + 9 * 3_600_000).toISOString(), allDay: false });
  const client: CalendarAgendaClient = {
    listSources: () => [{ id: 'team', label: 'Team schedule' }],
    readAgenda: async (_source, { start }) => ({ state: 'connected', items: [meeting(start, 'Stand-up')] }),
  };
  const supplement: CalendarAgendaSupplement = {
    label: 'CRM',
    readAgenda: vi.fn<CalendarAgendaSupplement['readAgenda']>(async ({ start }) =>
      ({ state: 'connected', items: [meeting(start, 'Discovery')] })),
    eventHref: item => 'https://crm.example.test/event/' + item.id,
  };
  window.localStorage.setItem('test-calendar-source', 'team');
  render(<CalendarAgenda client={client} preferenceKey="test-calendar-source" serviceName="Calendar" supplement={supplement} />);
  const crm = await screen.findByRole('button', { name: /^Discovery · CRM/ });
  expect(await screen.findByRole('button', { name: /^Stand-up/ })).toBeTruthy();
  expect(screen.getAllByRole('region', { name: 'Day timeline' })).toHaveLength(1);
  fireEvent.click(crm);
  expect(screen.getByRole('link', { name: 'Open in CRM' }).getAttribute('href')).toBe('https://crm.example.test/event/same-id');
  fireEvent.click(screen.getByRole('button', { name: 'Close event details' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Calendar source' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Calendar off' }));
  expect(window.localStorage.getItem('test-calendar-source')).toBe('team');
  expect(screen.queryByRole('button', { name: /^Stand-up/ })).toBeNull();
  expect(screen.getByRole('button', { name: /^Discovery · CRM/ })).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Next week' }));
  await screen.findByRole('button', { name: /^Discovery · CRM/ });
  expect(supplement.readAgenda).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole('button', { name: 'Now' }));
  await screen.findByRole('button', { name: /^Discovery · CRM/ });
  expect(screen.getByRole('heading', { name: 'Today’s agenda' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Calendar source' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Team schedule' }));
  expect(await screen.findByRole('button', { name: /^Stand-up/ })).toBeTruthy();
});

it('shows supplemental events while the primary is disconnected and keeps authorization visible', async () => {
  const client: CalendarAgendaClient = {
    listSources: () => [{ id: 'team', label: 'Team schedule' }],
    readAgenda: async () => ({ state: 'disconnected' }),
    authorize: async () => ({ state: 'opened' }),
  };
  const readAgenda = vi.fn<CalendarAgendaSupplement['readAgenda']>()
    .mockRejectedValueOnce(new Error('Offline'))
    .mockImplementation(async ({ start }) => ({ state: 'connected', more: true, items: [
      { id: 'offsite', title: 'Offsite', when: new Date(start).toISOString(), allDay: true },
    ] }));
  render(<CalendarAgenda client={client} defaultSourceId="team" supplement={{
    label: 'CRM', readAgenda, eventHref: () => 'javascript:void(0)',
  }} />);
  expect(await screen.findByRole('button', { name: 'Authorize Calendar' })).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Retry CRM' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Offsite · CRM' }));
  expect(screen.queryByRole('link', { name: 'Open in CRM' })).toBeNull();
  expect(screen.getByText('CRM returned a partial agenda.')).toBeTruthy();
});

it('tells the user to finish signing in when authorization needs a browser sign-in first', async () => {
  const client: CalendarAgendaClient = {
    listSources: () => [{ id: 'team', label: 'Team schedule' }],
    readAgenda: async () => ({ state: 'disconnected' }),
    authorize: async () => ({ state: 'signing-in' }),
  };
  render(<CalendarAgenda client={client} defaultSourceId="team" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Authorize Calendar' }));
  expect(await screen.findByText(/Finish signing in to Zana in your browser/)).toBeTruthy();
});

it.each([
  [{ state: 'opened' }, /Finish authorization in your browser/],
  [{ state: 'other' }, /Couldn’t open authorization/],
  [null, /Couldn’t open authorization/],
  ['throw', /Couldn’t open authorization/],
])('shows the right authorization notice for %j', async (outcome, notice) => {
  const client: CalendarAgendaClient = {
    listSources: () => [{ id: 'team', label: 'Team schedule' }],
    readAgenda: async () => ({ state: 'disconnected' }),
    authorize: async () => { if (outcome === 'throw') throw new Error('nope'); return outcome as never; },
  };
  render(<CalendarAgenda client={client} defaultSourceId="team" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Authorize Calendar' }));
  expect(await screen.findByText(notice)).toBeTruthy();
});

it('uses the same controls and event details in a compact list', async () => {
  const client: CalendarAgendaClient = {
    listSources: () => [{ id: 'team', label: 'Team schedule' }],
    readAgenda: async (_source, { start }) => ({ state: 'connected', items: [
      { id: 'one', title: 'Stand-up', when: new Date(start + 10 * 3_600_000).toISOString(), allDay: false,
        href: 'https://username@calendar.example.test/event', meetingHref: 'javascript:void(0)' },
    ] }),
  };
  const agenda = (presentation: 'list' | 'timeline') =>
    <CalendarAgenda client={client} defaultSourceId="team" presentation={presentation} />;
  const view = render(agenda('list'));
  const meeting = await screen.findByRole('button', { name: /^Stand-up/ });
  expect(meeting.closest('[role="region"]')?.getAttribute('aria-label')).toBe('Day agenda list');
  fireEvent.click(meeting);
  const details = within(screen.getByRole('dialog', { name: 'Stand-up' }));
  expect(details.queryByRole('link')).toBeNull();
  fireEvent.click(details.getByRole('button', { name: 'Close event details' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Now' }));
  expect(screen.getByRole('region', { name: 'Day agenda list' })).toBeTruthy();
  view.rerender(agenda('timeline'));
  expect(screen.getByRole('region', { name: 'Day timeline' })).toBeTruthy();
  expect(screen.getByRole('button', { name: /^Stand-up/ })).toBeTruthy();
});

it('paints the cached agenda and sources at once, then replaces them with the refreshed agenda', async () => {
  const cacheKey = 'test-calendar-cache';
  const event = (id: string, title: string) => ({ id, title, when: new Date().toISOString().slice(0, 10), allDay: true });
  const first: CalendarAgendaClient = {
    listSources: async () => [{ id: 'team', label: 'Team schedule' }],
    readAgenda: async () => ({ state: 'connected', items: [event('a', 'Planning')] })
  };
  render(<CalendarAgenda client={first} defaultSourceId="team" serviceName="Team calendar" cacheKey={cacheKey} />);
  await screen.findByText('Planning');
  cleanup();

  let finish!: (result: unknown) => void;
  const second: CalendarAgendaClient = {
    listSources: () => new Promise(() => {}),
    readAgenda: () => new Promise(resolve => { finish = resolve; })
  };
  render(<CalendarAgenda client={second} defaultSourceId="team" serviceName="Team calendar" cacheKey={cacheKey} />);
  expect(screen.getByText('Planning')).toBeTruthy();
  expect(screen.queryByText('Loading Team calendar…')).toBeNull();
  await waitFor(() => expect(finish).toBeTypeOf('function'));
  await act(async () => { finish({ state: 'connected', items: [event('b', 'Retro')] }); });
  expect(await screen.findByText('Retro')).toBeTruthy();
  expect(screen.queryByText('Planning')).toBeNull();
  cleanup();

  const expired: CalendarAgendaClient = {
    listSources: () => [{ id: 'team', label: 'Team schedule' }],
    readAgenda: async () => ({ state: 'expired' })
  };
  render(<CalendarAgenda client={expired} defaultSourceId="team" serviceName="Team calendar" cacheKey={cacheKey} />);
  await screen.findByText('Team calendar requires a connection.');
  expect(JSON.parse(window.localStorage.getItem(cacheKey + ':agendas') ?? '{}')).toEqual({});
  window.localStorage.removeItem(cacheKey + ':agendas');
  window.localStorage.removeItem(cacheKey + ':sources');
});

it('remembers a supplement agenda by its cache id', async () => {
  const cacheKey = 'test-supplement-cache';
  const today = new Date().toISOString().slice(0, 10);
  const client: CalendarAgendaClient = {
    listSources: () => [{ id: 'team', label: 'Team schedule' }],
    readAgenda: async () => ({ state: 'connected', items: [] })
  };
  const first: CalendarAgendaSupplement = { label: 'CRM', cacheId: 'org-1',
    readAgenda: async () => ({ state: 'connected', items: [{ id: 'c', title: 'Customer call', when: today, allDay: true }] }) };
  render(<CalendarAgenda client={client} defaultSourceId="team" supplement={first} cacheKey={cacheKey} />);
  await screen.findByRole('button', { name: /^Customer call · CRM/ });
  cleanup();

  const pending: CalendarAgendaSupplement = { label: 'CRM', cacheId: 'org-1', readAgenda: () => new Promise(() => {}) };
  render(<CalendarAgenda client={client} defaultSourceId="team" supplement={pending} cacheKey={cacheKey} />);
  expect(await screen.findByRole('button', { name: /^Customer call · CRM/ })).toBeTruthy();
  expect(screen.queryByText('Loading CRM…')).toBeNull();
  cleanup();

  const otherOrg: CalendarAgendaSupplement = { ...pending, cacheId: 'org-2' };
  render(<CalendarAgenda client={client} defaultSourceId="team" supplement={otherOrg} cacheKey={cacheKey} />);
  expect(await screen.findByText('Loading CRM…')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Customer call/ })).toBeNull();
  window.localStorage.removeItem(cacheKey + ':agendas');
  window.localStorage.removeItem(cacheKey + ':sources');
});

it('starts a validated direct agenda without waiting for other plugins and removes it when disabled', async () => {
  const gate = deferred<unknown>();
  const rows = [{ id: 'direct', enabled: true }, { id: 'other', enabled: true }];
  let changed!: (installed: typeof rows) => void;
  vi.stubGlobal('cc', { pluginApps: { list: async () => rows, onChanged: (listener: typeof changed) => {
    changed = listener;
    return () => {};
  } } });
  const rpc = vi.fn(async (_plugin: string, method: string) => {
    if (method === 'desktop.calendarSource') return gate.promise;
    return { state: 'connected', items: [{ id: 'm', title: 'Immediate', when: new Date().toISOString(), allDay: true }] };
  });
  const client = createPluginCalendarClient(rpc, { id: 'direct', label: 'Direct' });
  render(<CalendarAgenda client={client} defaultSourceId="direct" />);
  expect(await screen.findByText('Immediate')).toBeTruthy();
  await act(async () => gate.resolve({ version: 1, label: 'Other' }));
  expect(rpc.mock.calls.filter(([, method]) => method === 'desktop.calendarAgenda')).toHaveLength(1);
  await act(async () => changed([{ id: 'direct', enabled: false }]));
  expect(screen.queryByText('Immediate')).toBeNull();
});

it('does not overwrite newer agenda and supplement caches from obsolete requests', async () => {
  const cacheKey = 'calendar-race';
  const late = deferred<{ state: 'connected'; items: [] }>();
  const client = { listSources: () => [{ id: 'team', label: 'Team' }], readAgenda: vi.fn()
    .mockReturnValueOnce(late.promise).mockResolvedValue({ state: 'expired' }) };
  const supplement = { label: 'CRM', cacheId: 'account-1', readAgenda: vi.fn()
    .mockReturnValueOnce(late.promise).mockResolvedValue({ state: 'disconnected' }) };
  render(<CalendarAgenda client={client} defaultSourceId="team" cacheKey={cacheKey} supplement={supplement} />);
  await waitFor(() => expect(client.readAgenda).toHaveBeenCalledOnce());
  await act(async () => window.dispatchEvent(new Event('focus')));
  await screen.findByText('Calendar requires a connection.');
  await act(async () => late.resolve({ state: 'connected', items: [] }));
  expect(JSON.parse(localStorage.getItem(cacheKey + ':agendas')!)).toEqual({});
  localStorage.removeItem(cacheKey + ':agendas');
  localStorage.removeItem(cacheKey + ':sources');
});

it('refreshes the selected plugin on replacement, without refetching for unrelated inventory changes', async () => {
  const direct = { id: 'direct', label: 'Direct' };
  const installed = { id: direct.id, enabled: true, appUrl: '/direct.js?v=1' };
  let changed!: (installed: Array<{ id: string; enabled: boolean; appUrl: string }>) => void;
  vi.stubGlobal('cc', { pluginApps: { list: async () => [installed], onChanged: (listener: typeof changed) => {
    changed = listener;
    return () => {};
  } } });
  const old = deferred<unknown>();
  const agenda = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue({ state: 'connected', items: [] });
  const client = createPluginCalendarClient(async (_id, method) => method === 'desktop.calendarAgenda' ? agenda() : null, direct);
  render(<CalendarAgenda client={client} defaultSourceId={direct.id} />);
  await waitFor(() => expect(agenda).toHaveBeenCalledOnce());
  await act(async () => changed([installed, { ...installed, id: 'other' }]));
  expect(agenda).toHaveBeenCalledOnce();
  await act(async () => changed([{ ...installed, appUrl: '/direct.js?v=2' }]));
  expect(agenda).toHaveBeenCalledTimes(2);
  await act(async () => old.resolve({ state: 'expired' }));
  expect(screen.getByText('No events today.')).toBeTruthy();
});

it.each(['direct', 'shared'])('keeps a cached %s agenda during cold activation and drops it on live replacement', async selected => {
  const cacheKey = 'agenda-starting-' + selected;
  const preference = 'preferred-' + selected;
  const direct = { id: 'direct', label: 'Direct' };
  type Entry = { id: string; enabled: boolean; status?: string; starting?: true; generation?: string };
  const rows = (generation?: string): Entry[] => [
    { id: selected, enabled: true, ...(generation ? { generation } : { starting: true as const, status: 'degraded' }) },
    ...(selected === 'shared' ? [{ id: 'direct', enabled: true, generation: 'active' }] : [])
  ];
  let changed!: (items: Entry[]) => void;
  const start = new Date().setHours(0, 0, 0, 0);
  const cached = { state: 'connected', items: [{ id: 'x', title: 'Last meeting', when: new Date(start).toISOString(), allDay: true }] };
  localStorage.setItem(preference, selected);
  localStorage.setItem(cacheKey + ':sources', JSON.stringify([{ id: selected, label: 'Cached calendar' }]));
  localStorage.setItem(cacheKey + ':agendas', JSON.stringify({ [selected + ':' + start]: { savedAt: Date.now() - 60_000, agenda: cached } }));
  vi.stubGlobal('cc', { pluginApps: { list: async () => rows(), onChanged: (listener: typeof changed) => {
    changed = listener;
    return () => {};
  } } });
  const prior = deferred<unknown>();
  const replacement = deferred<unknown>();
  const events = vi.fn().mockReturnValueOnce(prior.promise).mockReturnValueOnce(replacement.promise);
  const rpc = vi.fn(async (id: string, method: string) =>
    method === 'desktop.calendarSource' ? { version: 1, label: 'Ready' } : events(id));
  const client = createPluginCalendarClient(rpc, direct);
  try {
    render(<CalendarAgenda client={client} defaultSourceId={direct.id} preferenceKey={preference} cacheKey={cacheKey} />);
    expect(screen.getByText('Last meeting')).toBeTruthy();
    await act(async () => {});
    expect(screen.getByText('Last meeting')).toBeTruthy();
    expect(rpc).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(cacheKey + ':sources')!)).toContainEqual(expect.objectContaining({ id: selected }));
    await act(async () => changed(rows('startup-generation')));
    expect(events).toHaveBeenCalledExactlyOnceWith(selected);
    expect(screen.getByText('Last meeting')).toBeTruthy();
    await act(async () => changed(rows('replacement-generation')));
    expect(events).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Last meeting')).toBeNull();
    expect(screen.getByText('Loading Calendar…')).toBeTruthy();
    await act(async () => prior.resolve(cached));
    expect(screen.queryByText('Last meeting')).toBeNull();
    await act(async () => replacement.resolve({ state: 'connected', items: [] }));
    expect(screen.getByText('No events today.')).toBeTruthy();
    expect(localStorage.getItem(preference)).toBe(selected);
    expect(localStorage.getItem(cacheKey + ':agendas')).not.toContain('generation');
  } finally {
    localStorage.removeItem(cacheKey + ':agendas');
    localStorage.removeItem(cacheKey + ':sources');
    localStorage.removeItem(preference);
  }
});

it('shows loading instead of missing while the saved connector awaits activation, even without a cache', async () => {
  const preference = 'test-calendar-source';
  localStorage.setItem(preference, 'workspace');
  const direct = { id: 'direct', label: 'Direct' };
  const rows = [{ ...direct, enabled: true }, { id: 'workspace', enabled: true, starting: true }];
  vi.stubGlobal('cc', { pluginApps: { list: async () => rows, onChanged: () => () => {} } });
  const rpc = vi.fn();
  const client = createPluginCalendarClient(rpc, direct);
  render(<CalendarAgenda client={client} defaultSourceId={direct.id} preferenceKey={preference} />);
  await act(async () => {});
  expect(screen.getByText('Loading Calendar…')).toBeTruthy();
  expect(screen.queryByText(/selected Calendar source is unavailable/)).toBeNull();
  expect(rpc).not.toHaveBeenCalled();
});
