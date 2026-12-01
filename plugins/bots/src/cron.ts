import { Cron } from 'croner';

/**
 * 5-field cron matcher with the same semantics as the host's
 * `zcc.background.schedule` matcher (star, comma lists, `/` steps). Kept local
 * because path-installed plugins cannot import SDK runtime values; ranges are
 * already expanded by `normalizeCron` before routines are stored.
 */
export function cronMatches(expr: string, date: Date = new Date()): boolean {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const [minute, hour, day, month, weekday] = parts as [string, string, string, string, string];
  return (
    fieldMatches(minute, date.getMinutes())
    && fieldMatches(hour, date.getHours())
    && fieldMatches(day, date.getDate())
    && fieldMatches(month, date.getMonth() + 1)
    && fieldMatches(weekday, date.getDay())
  );
}

function fieldMatches(field: string, value: number): boolean {
  return field.split(',').some((token) => tokenMatches(token, value));
}

function tokenMatches(token: string, value: number): boolean {
  if (token === '*') return true;
  const [base, stepRaw] = token.split('/');
  if (stepRaw === undefined) return Number(token) === value;
  const step = Number(stepRaw);
  if (!Number.isInteger(step) || step <= 0) return false;
  const start = base === '*' ? 0 : Number(base);
  if (!Number.isInteger(start)) return false;
  return value >= start && (value - start) % step === 0;
}

function fieldValues(field: string, low: number, high: number): number[] {
  return Array.from({ length: high - low + 1 }, (_, index) => low + index).filter(value => fieldMatches(field, value));
}

/** Forecast in the scheduler host's local time, including repeated DST minutes.
 * Skip nonmatching calendar days before walking the actual minutes of a matching day. */
export function nextRoutineRun(expr: string, after: number, timezone?: string): number | null {
  if (timezone) {
    const clock = zoneClock(timezone);
    const cron = wallSchedule(expr);
    // Enumerate the requested dates and times on a UTC calendar, then map
    // those wall-clock labels to real instants in the selected time zone.
    const start = new Date(wallMinute(clock, after));
    const end = new Date(start);
    end.setUTCFullYear(end.getUTCFullYear() + 40);
    let candidate = cron.nextRun(start);
    while (candidate && candidate <= end) {
      const instant = firstInstant(clock, candidate.getTime());
      if (instant !== undefined && instant > after) return instant;
      candidate = cron.nextRun(candidate);
    }
    return null;
  }
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minute, hour, day, month, weekday] = fields as [string, string, string, string, string];
  const values = (field: string, low: number, high: number) => new Set(fieldValues(field, low, high));
  const minutes = values(minute, 0, 59);
  const hours = values(hour, 0, 23);
  const months = values(month, 1, 12);
  const days = values(day, 1, 31);
  const weekdays = values(weekday, 0, 6);
  if (![minutes, hours, months, days, weekdays].every(set => set.size > 0)) return null;
  const cursor = new Date(Math.floor(after / 60_000) * 60_000 + 60_000);
  // A weekday-constrained leap day can take decades to recur.
  const endYear = cursor.getFullYear() + 40;
  while (cursor.getFullYear() < endYear) {
    if (months.has(cursor.getMonth() + 1) && days.has(cursor.getDate()) && weekdays.has(cursor.getDay())) {
      const today = cursor.getDate();
      do {
        if (hours.has(cursor.getHours()) && minutes.has(cursor.getMinutes())) return cursor.getTime();
        cursor.setTime(cursor.getTime() + 60_000);
      } while (cursor.getDate() === today);
    } else {
      cursor.setHours(24, 0, 0, 0);
    }
  }
  return null;
}

function cached<T>(entries: Map<string, T>, key: string, create: () => T): T {
  let value = entries.get(key);
  if (value === undefined) {
    value = create();
    if (entries.size >= 64) entries.delete(entries.keys().next().value!);
    entries.set(key, value);
  }
  return value;
}

const clocks = new Map<string, Intl.DateTimeFormat>();
function zoneClock(timezone: string): Intl.DateTimeFormat {
  return cached(clocks, timezone, () => new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, calendar: 'iso8601', numberingSystem: 'latn', year: 'numeric', month: 'numeric',
    day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }));
}

const schedules = new Map<string, Cron>();
function wallSchedule(expr: string): Cron {
  return cached(schedules, expr, () => {
    // The native matcher supports N/step and starts */step at zero in every field.
    const maxima = [59, 23, 31, 12, 6];
    const fields = expr.trim().split(/\s+/).map((field, index) => field.includes('/')
      ? fieldValues(field, index === 2 || index === 3 ? 1 : 0, maxima[index]!).join(',')
      : field);
    return new Cron(fields.join(' '), { timezone: 'UTC', domAndDow: true });
  });
}

/** UTC encoding of a wall-clock label, ignoring seconds to match five-field cron. */
function wallMinute(clock: Intl.DateTimeFormat, instant: number): number {
  const p = Object.fromEntries(clock.formatToParts(instant).map(part => [part.type, Number(part.value)]));
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!);
}

/** A skipped local minute has no instant. During a fold, use only the earlier occurrence. */
function firstInstant(clock: Intl.DateTimeFormat, wall: number): number | undefined {
  // Sampling either side covers changes of offset even when a region skips a whole day.
  const margin = 36 * 3_600_000;
  for (const probe of [wall - margin, wall + margin]) {
    const offset = wallMinute(clock, probe) - probe;
    const candidate = wall - offset;
    if (wallMinute(clock, candidate) === wall) return candidate;
  }
  return undefined;
}

export function zonedCronMatches(expr: string, date: Date, timezone: string): boolean {
  const clock = zoneClock(timezone);
  const instant = Math.floor(date.getTime() / 60_000) * 60_000;
  const wall = wallMinute(clock, instant);
  return wallSchedule(expr).match(new Date(wall)) && firstInstant(clock, wall) === instant;
}
