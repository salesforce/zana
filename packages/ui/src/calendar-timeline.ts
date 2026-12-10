export interface CalendarEvent {
  id: string;
  title: string;
  when: string;
  until?: string;
  allDay: boolean;
  href?: string;
  meetingHref?: string;
  location?: string;
  description?: string;
}

export const minute = 60_000;
// At 48 px per hour, 30 minutes gives a compact event row 24 px.
const minimumBlockMinutes = 30;

export function dayStart(date: Date, offset = 0) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset).getTime();
}

export function weekDays(day: number) {
  const date = new Date(day);
  const sinceMonday = (date.getDay() + 6) % 7;
  return Array.from({ length: 7 }, (_, index) => dayStart(date, index - sinceMonday));
}

/** Use elapsed time so skipped and repeated clock hours remain distinct. */
export function timelineHours(day: number, end: number) {
  const hours: number[] = [];
  for (let time = day; time < end; time += 60 * minute) hours.push(time);
  return hours;
}

export interface EventBlock<T extends CalendarEvent = CalendarEvent> {
  event: T;
  start: number;
  bottom: number;
  column: number;
  columns: number;
}

export function layoutTimedEvents<T extends CalendarEvent>(events: T[], day: number, end: number): EventBlock<T>[] {
  const intervals = events.filter(event => !event.allDay).flatMap(event => {
    const when = Date.parse(event.when);
    const until = Date.parse(event.until ?? '');
    const actualEnd = until > when ? until : when + minimumBlockMinutes * minute;
    if (!Number.isFinite(when) || when >= end || actualEnd <= day) return [];
    const start = Math.max(day, when);
    // Clip the event to this day, then reserve enough room for both labels.
    const bottom = Math.max(Math.min(end, actualEnd), start + minimumBlockMinutes * minute);
    return [{ event, start, bottom }];
  }).sort((a, b) => a.start - b.start || b.bottom - a.bottom);

  const blocks: EventBlock<T>[] = [];
  let laneEnds: number[] = [];
  let group: EventBlock<T>[] = [];
  let groupEnd = day;
  function finishGroup() {
    for (const item of group) item.columns = laneEnds.length;
    blocks.push(...group);
    group = [];
    laneEnds = [];
  }
  for (const interval of intervals) {
    if (interval.start >= groupEnd && group.length) finishGroup();
    const freeLane = laneEnds.findIndex(laneEnd => laneEnd <= interval.start);
    const column = freeLane < 0 ? laneEnds.length : freeLane;
    laneEnds[column] = interval.bottom;
    group.push({ ...interval, column, columns: 1 });
    groupEnd = Math.max(groupEnd, interval.bottom);
  }
  finishGroup();
  return blocks;
}

export function timelineAnchor(blocks: EventBlock[], day: number, end: number, now: number) {
  if (now >= day && now < end && blocks.some(block => block.bottom > now && block.start <= now + 3 * 60 * minute)) {
    return Math.max(day, now - 50 * minute);
  }
  return blocks.length ? Math.max(day, blocks[0].start - 35 * minute) : dayStart(new Date(day)) + 8 * 60 * minute;
}
