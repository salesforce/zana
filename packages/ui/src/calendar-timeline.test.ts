import { expect, it } from 'vitest';
import { dayStart, layoutTimedEvents, minute, timelineAnchor, timelineHours, weekDays } from './calendar-timeline.js';

const day = new Date(2026, 11, 8).getTime();
const end = dayStart(new Date(day), 1);
const at = (time: number) => new Date(day + time * minute).toISOString();
const event = (id: string, start: number, finish?: number) => ({
  id, title: id, when: at(start), until: finish === undefined ? undefined : at(finish), allDay: false
});

it('assigns overlapping events to separate lanes and reuses space below the overlap', () => {
  const rows = layoutTimedEvents([
    event('first', 540, 600), event('overlap', 570, 630), event('adjacent', 600, 630), event('later', 690),
    { ...event('all-day', 0, 1440), allDay: true }
  ], day, end);
  expect(rows.map(row => [row.event.id, row.column, row.columns])).toEqual([
    ['first', 0, 2], ['overlap', 1, 2], ['adjacent', 0, 2], ['later', 0, 1]
  ]);
  expect(rows[0].bottom - rows[0].start).toBe(60 * minute);
  expect(rows[3].bottom - rows[3].start).toBe(30 * minute);
});

it('clips events to the visible day and keeps short meetings legible without covering each other', () => {
  const rows = layoutTimedEvents([
    event('outside', -70, -20), event('overnight', -45, 10),
    event('short', 12, 15), event('continues', 1430, 1460), { ...event('bad', 0), when: 'invalid' }
  ], day, end);
  expect(rows.map(row => row.event.id)).toEqual(['overnight', 'short', 'continues']);
  expect(rows[0].start).toBe(day);
  expect(rows[1].column).toBe(1);
  expect(rows[0].bottom - rows[0].start).toBe(30 * minute);
  expect(rows[1].bottom - rows[1].start).toBe(30 * minute);
  expect(rows[2].start).toBe(end - 10 * minute);
  expect(rows[2].bottom).toBe(end + 20 * minute);
});

it('lays out a civil week and uses elapsed time on daylight saving days', () => {
  expect(weekDays(day).map(date => new Date(date).getDay())).toEqual([1, 2, 3, 4, 5, 6, 0]);
  expect(weekDays(day)).toContain(day);
  const spring = new Date('2026-03-29T00:00:00+01:00').getTime();
  const springEnd = new Date('2026-03-30T00:00:00+02:00').getTime();
  expect(timelineHours(spring, springEnd)).toHaveLength(23);
  const autumn = new Date('2026-10-25T00:00:00+02:00').getTime();
  const autumnEnd = new Date('2026-10-26T00:00:00+01:00').getTime();
  expect(timelineHours(autumn, autumnEnd)).toHaveLength(25);
});

it('starts near the current time when a meeting is close and otherwise near the first meeting', () => {
  const blocks = layoutTimedEvents([event('first', 540, 600)], day, end);
  expect(timelineAnchor(blocks, day, end, day + 565 * minute)).toBe(day + 515 * minute);
  expect(timelineAnchor(blocks, day, end, end)).toBe(day + 505 * minute);
  expect(timelineAnchor([], day, end, end)).toBe(day + 480 * minute);
});
