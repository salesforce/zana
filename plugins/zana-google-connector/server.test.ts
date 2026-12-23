import { describe, expect, it, vi } from 'vitest';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import plugin, { desktopCalendar, nextMeetingSignal } from './server.mjs';

const at = (minutes: number, base: number) => new Date(base + minutes * 60_000).toISOString();

describe('nextMeetingSignal', () => {
  const now = Date.parse('2026-12-10T09:00:00Z');

  it('picks the next timed event, skipping all-day and finished ones', () => {
    const signal = nextMeetingSignal([
      { title: 'Offsite', when: '2026-12-10', allDay: true },
      { title: 'Standup', when: at(-60, now), until: at(-45, now) },
      { title: 'Design review', when: at(90, now), until: at(120, now) },
      { title: 'Customer call', when: at(40, now), until: at(70, now) }
    ], now);
    expect(signal).toMatchObject({ label: 'Customer call · in 40 min' });
    expect(signal).not.toHaveProperty('attention');
    expect(signal!.value).toMatch(/\d/);
  });

  it('flags meetings that are under way or starting soon', () => {
    expect(nextMeetingSignal([{ title: 'Sync', when: at(-10, now), until: at(20, now) }], now))
      .toMatchObject({ label: 'Sync · now', attention: true });
    expect(nextMeetingSignal([{ title: 'Sync', when: at(10, now), until: at(20, now) }], now))
      .toMatchObject({ label: 'Sync · in 10 min', attention: true });
    expect(nextMeetingSignal([{ when: at(125, now) }], now)).toMatchObject({ label: 'Busy · in 2 h 5 min' });
  });

  it('reports a free day and rejects unusable input', () => {
    expect(nextMeetingSignal([], now)).toEqual({ value: 'Free', label: 'No more meetings today' });
    expect(nextMeetingSignal(null, now)).toBeNull();
    expect(nextMeetingSignal([{ title: 'x'.repeat(100), when: at(30, now) }], now)!.label).toMatch(/^x{55}… · in 30 min$/);
  });
});

describe('next meeting starter', () => {
  it('is available only while Calendar is connected and reads today with the host signal', async () => {
    const calendar = vi.fn(async (action: string) => action === 'status'
      ? { state: 'connected' }
      : { state: 'connected', items: [] });
    const { zcc, harness } = createFakePluginHost({ pluginId: 'zana-google-connector' });
    plugin(zcc, { desktopCalendar: calendar });
    const starter = harness.starters.find((row) => row.id === 'next-meeting')!;
    expect(starter).toMatchObject({ sources: ['Calendar'], icon: 'CalendarClock' });

    const abort = new AbortController();
    const ctx = { projectId: null, signal: abort.signal };
    await expect(starter.available!(ctx)).resolves.toBe(true);
    await expect(starter.signal!(ctx)).resolves.toEqual({ value: 'Free', label: 'No more meetings today' });
    const [, range, passed] = calendar.mock.calls[1]! as unknown as [string, { start: number; end: number }, AbortSignal];
    expect(passed).toBe(abort.signal);
    expect(range.end).toBeGreaterThan(range.start);

    calendar.mockResolvedValue({ state: 'disconnected' });
    await expect(starter.available!(ctx)).resolves.toBe(false);
    await expect(starter.signal!(ctx)).resolves.toBeNull();
  });
});

describe('desktopCalendar through the host service', () => {
  const day = 86_400_000;
  const withHost = (hostService: (...args: unknown[]) => Promise<unknown>) => {
    const { zcc } = createFakePluginHost({ pluginId: 'zana-google-connector' });
    return { ...zcc, sandbox: { ...zcc.sandbox, hostService } } as never;
  };

  it('returns the parsed body and passes only service, action and integer params', async () => {
    const hostService = vi.fn(async () => ({ ok: true, status: 200, body: { state: 'connected', items: [] } }));
    const zcc = withHost(hostService);
    await expect(desktopCalendar(zcc, 'status')).resolves.toEqual({ state: 'connected', items: [] });
    await expect(desktopCalendar(zcc, 'events', { start: 1_000, end: 2_000 })).resolves.toMatchObject({ state: 'connected' });
    await desktopCalendar(zcc, 'connect');
    await desktopCalendar(zcc, 'disconnect');
    expect(hostService.mock.calls).toEqual([
      ['calendar', 'status', undefined],
      ['calendar', 'events', { start: 1_000, end: 2_000 }],
      ['calendar', 'connect', undefined],
      ['calendar', 'disconnect', undefined]
    ]);
  });

  it('maps host failures to disconnected and unavailable, and never throws on a refused call', async () => {
    await expect(desktopCalendar(withHost(async () => ({ ok: false, reason: 'disconnected' })), 'status')).resolves.toEqual({ state: 'disconnected' });
    await expect(desktopCalendar(withHost(async () => ({ ok: false, reason: 'unavailable' })), 'status')).resolves.toEqual({ state: 'unavailable' });
    await expect(desktopCalendar(withHost(async () => { throw new Error('Host service call is not declared by this plugin'); }), 'status')).resolves.toEqual({ state: 'unavailable' });
    await expect(desktopCalendar(withHost(async () => undefined), 'status')).resolves.toEqual({ state: 'unavailable' });
  });

  it('skips the call when already aborted', async () => {
    const hostService = vi.fn();
    const abort = new AbortController();
    abort.abort();
    await expect(desktopCalendar(withHost(hostService), 'status', {}, abort.signal)).resolves.toEqual({ state: 'unavailable' });
    expect(hostService).not.toHaveBeenCalled();
  });

  it('does not return success when aborted while the host call is pending', async () => {
    let resolve!: (value: unknown) => void;
    const hostService = vi.fn(() => new Promise(r => { resolve = r; }));
    const abort = new AbortController();
    const result = desktopCalendar(withHost(hostService), 'status', {}, abort.signal);
    abort.abort();
    resolve({ ok: true, status: 200, body: { state: 'connected', items: [] } });
    await expect(result).resolves.toEqual({ state: 'unavailable' });
  });

  it('rejects bad ranges before asking the host', async () => {
    const hostService = vi.fn();
    const zcc = withHost(hostService);
    for (const range of [{ start: 5, end: 5 }, { start: 0, end: 9 * day }, { start: 'x', end: 1 }, { start: NaN, end: 1 }, {}]) {
      await expect(desktopCalendar(zcc, 'events', range)).rejects.toThrow('time range');
    }
    expect(hostService).not.toHaveBeenCalled();
  });

  it('declares only the actions the worker uses, with no net and no token-bearing host file reads', async () => {
    const manifest = (await import('./package.json')).default.zcc.sandbox as Record<string, unknown>;
    expect(manifest).not.toHaveProperty('net');
    expect(manifest).not.toHaveProperty('netHosts');
    const [service] = manifest.hostServices as Array<{ actions: Array<{ name: string; method: string; path: string }> }>;
    expect(service.actions.map(({ name, method, path }) => [name, method, path])).toEqual([
      ['status', 'POST', '/status'], ['connect', 'POST', '/connect'], ['disconnect', 'POST', '/disconnect'], ['events', 'POST', '/events']
    ]);
  });
});
