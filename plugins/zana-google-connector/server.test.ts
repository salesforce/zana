import { describe, expect, it, vi } from 'vitest';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import plugin, { nextMeetingSignal } from './server.mjs';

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
