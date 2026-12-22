// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CalendarAgenda, type CalendarAgendaClient, type CalendarAgendaSupplement } from './calendar-agenda.js';

afterEach(() => {
  cleanup();
  window.localStorage.removeItem('test-calendar-source');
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
