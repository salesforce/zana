import { ChevronLeft, ChevronRight, Clock3, ExternalLink, MapPin, RefreshCw, Video, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { dayStart, layoutTimedEvents, minute, timelineAnchor, timelineHours, weekDays, type CalendarEvent } from './calendar-timeline.js';
import { PopoverPicklist } from './popover-picklist.js';
import { CockpitStencil } from './cockpit-stencil.js';
import type { CalendarAgendaClient, CalendarRange } from './calendar-source-client.js';
import { useCalendarSources } from './use-calendar-sources.js';

export { createPluginCalendarClient } from './calendar-source-client.js';
export type { CalendarAgendaClient, CalendarRange, CalendarSource, CalendarSourceInventory, CalendarSourceList } from './calendar-source-client.js';
export type { CalendarEvent } from './calendar-timeline.js';

export type CalendarAgendaResult = { state: 'connected'; items: CalendarEvent[]; more?: boolean; account?: string } |
  { state: 'unavailable' | 'disconnected' | 'expired' };

export interface CalendarAgendaSupplement {
  label: string;
  readAgenda(range: CalendarRange): Promise<CalendarAgendaResult>;
  eventHref?(event: CalendarEvent): string;
  /** Identifies this supplement's data (for example an org) so the agenda `cacheKey` can remember it too. */
  cacheId?: string;
}

export interface CalendarAgendaProps {
  client: CalendarAgendaClient;
  serviceName?: string;
  icon?: ReactNode;
  defaultSourceId?: string;
  /** Set the same key on agendas that share a saved source. */
  preferenceKey?: string;
  supplement?: CalendarAgendaSupplement;
  /** Use a chronological list when the host panel has limited space. */
  presentation?: 'timeline' | 'list';
  /**
   * Remember the last sources and connected agendas under this localStorage key so the
   * card paints instantly on the next open while it refreshes in the background.
   */
  cacheKey?: string;
}

/** Use the same agenda density in every resizable cockpit card. */
export function calendarAgendaPresentation({ width, height }: { width: number; height: number }) {
  return width < 355 || height < 405 ? 'list' : 'timeline';
}

type DisplayEvent = CalendarEvent & { sourceLabel?: string };
const primaryOff = ':primary-off';

const dateLabel = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const timeLabel = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'full' });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const hourLabel = new Intl.DateTimeFormat(undefined, { hour: 'numeric' });
const pixelsPerHour = 48;
const scaleMinutes = (duration: number) => duration / (60 * minute) * pixelsPerHour;

type Agenda = { state: 'connected'; items: CalendarEvent[]; more: boolean; account?: string } |
  { state: 'loading' | 'unavailable' | 'disconnected' | 'expired' };

function normalizeAgenda(raw: unknown): Agenda {
  if (!raw || typeof raw !== 'object' || !('state' in raw)) return { state: 'unavailable' };
  if (raw.state === 'disconnected' || raw.state === 'expired') return { state: raw.state };
  if (raw.state !== 'connected' || !('items' in raw) || !Array.isArray(raw.items)) return { state: 'unavailable' };
  const items: CalendarEvent[] = raw.items.slice(0, 100).filter(item => item &&
    typeof item.id === 'string' && typeof item.title === 'string' &&
    typeof item.when === 'string' && Number.isFinite(Date.parse(item.when)) &&
    typeof item.allDay === 'boolean');
  items.sort((a, b) => Number(b.allDay) - Number(a.allDay) || Date.parse(a.when) - Date.parse(b.when));
  return { state: 'connected', items, account: 'account' in raw && typeof raw.account === 'string' ? raw.account.slice(0, 254) : undefined, more: ('more' in raw && raw.more === true) || raw.items.length > items.length };
}

type CachedAgendas = Record<string, { agenda: Agenda; savedAt: number }>;
const agendaCacheLimit = 14;
const agendaCacheAge = 7 * 24 * 60 * 60 * 1000;

function readAgendaCache(key: string): CachedAgendas {
  try {
    const value = JSON.parse(window.localStorage.getItem(key + ':agendas') ?? '{}') as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as CachedAgendas : {};
  } catch { return {}; }
}

function cachedAgenda(key: string | undefined, entry: string, validFrom?: number): Agenda | undefined {
  if (!key) return undefined;
  const cached = readAgendaCache(key)[entry];
  if (!cached || typeof cached.savedAt !== 'number' || Date.now() - cached.savedAt > agendaCacheAge) return undefined;
  if (validFrom !== undefined && cached.savedAt < validFrom) return undefined;
  const agenda = normalizeAgenda(cached.agenda);
  return agenda.state === 'connected' ? agenda : undefined;
}

/** Only connected agendas are kept; a disconnected or expired source forgets its entry. */
function storeAgenda(key: string, entry: string, agenda: Agenda) {
  try {
    const all = readAgendaCache(key);
    if (agenda.state === 'connected') all[entry] = { agenda, savedAt: Date.now() };
    else if (agenda.state !== 'unavailable') delete all[entry];
    else return;
    const kept = Object.entries(all).sort((a, b) => b[1].savedAt - a[1].savedAt).slice(0, agendaCacheLimit);
    window.localStorage.setItem(key + ':agendas', JSON.stringify(Object.fromEntries(kept)));
  } catch { /* Caching is best-effort. */ }
}

function eventTime(item: CalendarEvent, start: number, end: number) {
  if (item.allDay) return 'All day';
  const when = Date.parse(item.when);
  const until = typeof item.until === 'string' ? Date.parse(item.until) : NaN;
  if (when < start) return until < end ? 'Until ' + timeLabel.format(until) : 'Continues';
  if (!Number.isFinite(until) || until < when) return timeLabel.format(when);
  return until < end ? timeLabel.formatRange(when, until) : timeLabel.format(when) + ' · continues tomorrow';
}

function safeEventHref(href: unknown) {
  if (typeof href !== 'string' || href.length > 4096 || !URL.canParse(href)) return;
  const url = new URL(href);
  if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url.href;
}

const styles = `
.zcc-cockpit-calendar {
  --agenda-border: var(--border, var(--border-default, #dce5ef));
  --agenda-muted: var(--text-muted, #526479);
  --agenda-accent: #4d8bc7;
  --agenda-tint: color-mix(in srgb, var(--agenda-accent) 13%, var(--bg-panel, white));
  min-width: 0; border: 1px solid var(--agenda-border); border-radius: 16px;
  background: var(--bg-panel, #fff); color: var(--text-primary, #172333); box-shadow: 0 3px 9px #203e6109;
}
.zcc-cockpit-calendar > header { display: grid; grid-template-columns: minmax(0, 1fr) fit-content(48%); align-items: center; gap: 3px 8px; padding: 12px 13px 5px; }
.zcc-cockpit-calendar h2 { display: flex; align-items: center; gap: 7px; margin: 0; font-size: 16px; line-height: 1.25; }
.zcc-cockpit-calendar .agenda-logo { display: flex; flex: none; }
.zcc-cockpit-calendar header p { grid-column: 1 / -1; margin: 0; color: var(--agenda-muted); font-size: 12px; overflow-wrap: anywhere; }
.zcc-cockpit-calendar button { min-width: 0; min-height: 26px; color: inherit; font: inherit; font-size: 12px; cursor: pointer; border: 1px solid transparent; border-radius: 7px; background: transparent; }
.zcc-cockpit-calendar button:hover:enabled { background: var(--agenda-tint); }
.zcc-cockpit-calendar :is(button, .agenda-scroll):focus-visible { outline: 2px solid var(--agenda-accent); outline-offset: -2px; }
.zcc-cockpit-calendar button:disabled { cursor: default; opacity: .65; }
.zcc-cockpit-calendar .agenda-controls { display: flex; align-items: center; gap: 2px; }
.zcc-cockpit-calendar .agenda-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 0 10px 4px; }
.zcc-cockpit-calendar .agenda-source { grid-column: 2; grid-row: 1; justify-self: end; min-width: 0; max-width: 100%; }
.zcc-cockpit-calendar button.agenda-source-button { display: flex; align-items: center; gap: 5px; max-width: 100%; border-color: var(--agenda-border); padding: 4px 8px; }
.zcc-cockpit-calendar .agenda-source-button > span { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.zcc-cockpit-calendar .agenda-source-button > svg { flex: none; }
.zcc-cockpit-calendar button.agenda-now-button { display: inline-flex; align-items: center; gap: 4px; padding: 3px 7px; border-color: var(--agenda-border); }
.zcc-cockpit-calendar .calendar-state a { color: var(--accent, #085cae); }
.zcc-cockpit-calendar .agenda-controls button { display: inline-flex; align-items: center; justify-content: center; padding: 3px 6px; }
.zcc-cockpit-calendar .agenda-week { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 3px; padding: 0 10px 10px; }
.zcc-cockpit-calendar .agenda-week button { display: grid; justify-items: center; gap: 2px; padding: 5px 0; }
.zcc-cockpit-calendar .agenda-week button span { font-size: 10px; color: var(--agenda-muted); }
.zcc-cockpit-calendar .agenda-week button strong { font-size: 14px; font-variant-numeric: tabular-nums; }
.zcc-cockpit-calendar .agenda-week button[aria-pressed="true"] { background: var(--agenda-tint); border-color: color-mix(in srgb, var(--agenda-accent) 60%, transparent); }
.zcc-cockpit-calendar .agenda-week button[aria-current="date"] strong { text-decoration: underline; text-decoration-color: var(--agenda-accent); text-underline-offset: 3px; }
.zcc-cockpit-calendar .agenda-all-day { display: flex; align-items: baseline; gap: 8px; padding: 8px 10px; border-top: 1px solid var(--agenda-border); }
.zcc-cockpit-calendar .agenda-all-day > span { flex: none; font-size: 11px; color: var(--agenda-muted); }
.zcc-cockpit-calendar .agenda-all-day > div { display: flex; flex-wrap: wrap; gap: 4px; min-width: 0; }
.zcc-cockpit-calendar .agenda-all-day button { min-height: 23px; background: color-mix(in srgb, #9a78cc 20%, var(--bg-panel, white)); padding: 2px 7px; overflow-wrap: anywhere; text-align: start; }
.zcc-cockpit-calendar .agenda-sources { display: flex; flex-wrap: wrap; gap: 5px 12px; padding: 5px 10px; border-top: 1px solid var(--agenda-border); color: var(--agenda-muted); font-size: 11px; }
.zcc-cockpit-calendar .agenda-sources span { display: inline-flex; align-items: center; gap: 4px; }
.zcc-cockpit-calendar .agenda-sources span::before { content: ''; width: 7px; height: 7px; border-radius: 50%; background: var(--agenda-accent); }
.zcc-cockpit-calendar .agenda-sources span[data-off]::before { background: var(--agenda-muted); }
.zcc-cockpit-calendar :is(.agenda-event, .agenda-sources span)[data-supplement] { --agenda-accent: #9474cb; }
.zcc-cockpit-calendar .agenda-scroll {
  height: 320px; overflow: auto; overscroll-behavior: contain; border-top: 1px solid var(--agenda-border);
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--agenda-muted) 75%, var(--bg-panel, #fff)) transparent;
}
.zcc-cockpit-calendar .agenda-grid { position: relative; margin-inline: 52px 9px; border-inline-start: 1px solid var(--agenda-border); }
.zcc-cockpit-calendar .agenda-hour,
.zcc-cockpit-calendar .agenda-now { position: absolute; inset-inline: 0; border-top: 1px solid var(--agenda-border); }
.zcc-cockpit-calendar .agenda-hour span,
.zcc-cockpit-calendar .agenda-now span { position: absolute; inset-inline-end: calc(100% + 5px); transform: translateY(-50%); white-space: nowrap; font-size: 10px; color: var(--agenda-muted); }
.zcc-cockpit-calendar .agenda-now { border-color: #c44c66; pointer-events: none; z-index: 1; }
.zcc-cockpit-calendar .agenda-now span { padding: 1px 2px; color: var(--text-primary, #172333); background: var(--bg-panel, #fff); }
.zcc-cockpit-calendar .agenda-event { position: absolute; display: grid; align-content: start; gap: 1px; overflow: hidden; box-sizing: border-box; min-height: 0; margin-inline: 2px; padding: 3px 7px; text-align: start; background: var(--agenda-tint); border-color: color-mix(in srgb, var(--agenda-accent) 32%, transparent); border-inline-start: 3px solid var(--agenda-accent); line-height: 1.2; }
.zcc-cockpit-calendar .agenda-event[data-alt="true"] { --agenda-accent: #9474cb; }
.zcc-cockpit-calendar .agenda-event:hover { filter: brightness(.95); }
.zcc-cockpit-calendar .agenda-event strong, .zcc-cockpit-calendar .agenda-event span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zcc-cockpit-calendar .agenda-event strong { font-size: 13px; line-height: 15px; }
.zcc-cockpit-calendar .agenda-event span { font-size: 11px; line-height: 13px; color: var(--agenda-muted); }
.zcc-cockpit-calendar .agenda-event[data-compact="true"] { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding-block: 2px; }
.zcc-cockpit-calendar .agenda-event[data-compact="true"] strong { min-width: 0; }
.zcc-cockpit-calendar .agenda-event[data-compact="true"] span { flex: none; max-width: 46%; }
.zcc-cockpit-calendar .agenda-event[data-supplement] { grid-template-columns: minmax(0, 1fr) auto; align-content: center; }
.zcc-cockpit-calendar .agenda-event[data-supplement] strong { grid-column: 1 / -1; }
.zcc-cockpit-calendar .agenda-event[data-supplement] .agenda-event-source { justify-self: start; min-width: 0; padding: 0 3px; border-radius: 3px; background: color-mix(in srgb, var(--agenda-accent) 20%, var(--bg-panel, white)); color: inherit; font-size: 9px; }
.zcc-cockpit-calendar .agenda-event[data-compact="true"] .agenda-event-source { max-width: 28%; }
.zcc-cockpit-calendar .agenda-scroll[data-list] { position: relative; }
.zcc-cockpit-calendar .agenda-scroll[data-list] .agenda-grid { position: static; display: grid; gap: 5px; margin: 0; padding: 6px; border: 0; min-width: 0; }
.zcc-cockpit-calendar .agenda-scroll[data-list] .agenda-event {
  position: static; display: flex; align-items: baseline; flex-wrap: wrap; gap: 2px 6px; margin: 0; padding: 5px 8px;
}
.zcc-cockpit-calendar .agenda-scroll[data-list] .agenda-event strong { flex: 1 0 100%; white-space: normal; overflow-wrap: anywhere; }
.zcc-cockpit-calendar .agenda-scroll[data-list] .agenda-event span { max-width: 100%; }
.zcc-cockpit-calendar .calendar-state { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; padding: 10px 13px; border-top: 1px solid var(--agenda-border); }
.zcc-cockpit-calendar .calendar-state p { margin: 0; color: var(--agenda-muted); font-size: 12px; }
.zcc-cockpit-calendar .calendar-state button { display: inline-flex; align-items: center; gap: 5px; padding: 4px 7px; border-color: var(--agenda-border); }
.zcc-cockpit-calendar .calendar-stencil { padding: 10px 13px; border-top: 1px solid var(--agenda-border); }
.zcc-cockpit-calendar .calendar-stencil[data-partial="true"] { flex: none; }
.zcc-cockpit-calendar .agenda-details {
  box-sizing: border-box; width: min(420px, calc(100vw - 24px)); max-height: calc(100dvh - 24px); overflow: auto;
  padding: 16px; border: 1px solid var(--agenda-border); border-radius: 14px; overflow-wrap: anywhere;
  color: var(--text-primary, #172333); background: var(--bg-panel, #fff); box-shadow: 0 14px 56px #14203355;
}
.zcc-cockpit-calendar .agenda-details::backdrop { background: #14203360; }
.zcc-cockpit-calendar .agenda-detail-heading { display: flex; justify-content: space-between; align-items: start; gap: 8px; }
.zcc-cockpit-calendar .agenda-detail-heading h3 { margin: 0; font-size: 18px; line-height: 1.25; }
.zcc-cockpit-calendar .agenda-detail-heading button { flex: none; display: grid; place-items: center; width: 28px; }
.zcc-cockpit-calendar .agenda-detail-meta { margin: 4px 0 0; color: var(--agenda-muted); font-size: 12px; }
.zcc-cockpit-calendar .agenda-detail-location { display: flex; align-items: start; gap: 6px; margin: 12px 0 0; }
.zcc-cockpit-calendar .agenda-detail-location svg { flex: none; }
.zcc-cockpit-calendar .agenda-detail-description { margin: 12px 0 0; white-space: pre-wrap; line-height: 1.5; }
.zcc-cockpit-calendar .agenda-detail-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
.zcc-cockpit-calendar .agenda-detail-actions a {
  display: inline-flex; align-items: center; gap: 6px; padding: 6px 9px; border: 1px solid var(--agenda-border);
  border-radius: 7px; color: var(--text-primary, #172333); text-decoration: none; font-size: 12px;
}
.zcc-cockpit-calendar .agenda-detail-actions a:hover { background: var(--agenda-tint); }
.zcc-cockpit-calendar .agenda-detail-actions a:focus-visible { outline: 2px solid var(--agenda-accent); outline-offset: 2px; }
.zcc-cockpit-calendar .agenda-detail-actions .agenda-join-meeting { background: var(--agenda-tint); }
`;

function EventDetails({ event, day, end, serviceName, onClose }: {
  event: DisplayEvent; day: number; end: number; serviceName: string; onClose(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const source = event.sourceLabel ?? serviceName;
  const href = safeEventHref(event.href);
  const meeting = safeEventHref(event.meetingHref);
  const location = typeof event.location === 'string' && event.location.slice(0, 512).trim();
  const description = typeof event.description === 'string' && event.description.slice(0, 4000).trim();
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="agenda-details" aria-labelledby={titleId} onClose={onClose}>
    <div className="agenda-detail-heading">
      <h3 id={titleId}>{event.title || 'Busy'}</h3>
      <button type="button" aria-label="Close event details" onClick={() => dialog.current?.close()}><X size={16} aria-hidden="true" /></button>
    </div>
    <p className="agenda-detail-meta">{dateLabel.format(day)} · {eventTime(event, day, end)} · {source}</p>
    {location && <p className="agenda-detail-location"><MapPin size={15} aria-hidden="true" />{location}</p>}
    {description && <p className="agenda-detail-description">{description}</p>}
    {(meeting || href) && <div className="agenda-detail-actions">
      {meeting && <a className="agenda-join-meeting" href={meeting} target="_blank" rel="noreferrer"><Video size={15} aria-hidden="true" />Join meeting</a>}
      {href && href !== meeting && <a href={href} target="_blank" rel="noreferrer">Open in {source}<ExternalLink size={13} aria-hidden="true" /></a>}
    </div>}
  </dialog>;
}

interface DayTimelineProps {
  events: DisplayEvent[];
  day: number;
  end: number;
  now: number;
  jump?: { time: number };
  legend?: ReactNode;
  list: boolean;
  serviceName: string;
}

function DayTimeline({ events, day, end, now, jump, legend, list, serviceName }: DayTimelineProps) {
  const [selected, setSelected] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const blocks = layoutTimedEvents(events, day, end);
  const allDay = events.filter(event => event.allDay);
  const columnsNeeded = Math.max(1, ...blocks.map(block => block.columns));
  const gridEnd = Math.max(end, ...blocks.map(block => block.bottom));
  const detail = events.find(item => item.id === selected);
  const anchor = useRef(timelineAnchor(blocks, day, end, now));
  const nowVisible = now >= day && now < end;
  const listLength = list ? blocks.length : 0;

  useLayoutEffect(() => {
    const viewport = scroll.current;
    if (!viewport) return;
    if (list) {
      const next = jump && Array.from(viewport.querySelectorAll<HTMLElement>('[data-agenda-until]'))
        .find(entry => Number(entry.dataset.agendaUntil) > jump.time);
      viewport.scrollTop = next
        ? next.offsetTop
        : jump ? viewport.scrollHeight : 0;
      return;
    }
    const position = jump
      ? scaleMinutes(jump.time - day) + 9 - viewport.clientHeight / 3
      : scaleMinutes(anchor.current - day);
    viewport.scrollTop = Math.max(0, position);
  }, [day, jump, list, listLength]);

  function openDetails(item: CalendarEvent, button: HTMLButtonElement) {
    setSelected(item.id);
    trigger.current = button;
  }

  return <>
    {allDay.length > 0 && <div className="agenda-all-day"><span>All day</span>
      <div>{allDay.map(item => <button key={item.id} aria-haspopup="dialog" type="button"
        onClick={event => openDetails(item, event.currentTarget)}>{item.title || 'Busy'}{item.sourceLabel && ' · ' + item.sourceLabel}</button>)}</div>
    </div>}
    {legend}
    <div className="agenda-scroll" ref={scroll} data-list={list ? '' : undefined} tabIndex={0}
      role="region" aria-label={list ? 'Day agenda list' : 'Day timeline'}>
      <div className="agenda-grid" style={list ? undefined : { height: scaleMinutes(gridEnd - day) + 12, ...(columnsNeeded > 3 && { minWidth: columnsNeeded * 76 }) }}>
        {!list && timelineHours(day, end).map(hour => <div className="agenda-hour" aria-hidden="true" key={hour}
          style={{ top: scaleMinutes(hour - day) + 9 }}><span>{hourLabel.format(hour)}</span></div>)}
        {blocks.map(({ event, start, bottom, column, columns }) => {
          const time = eventTime(event, day, end);
          const title = event.title || 'Busy';
          const label = title + (event.sourceLabel ? ' · ' + event.sourceLabel : '') + ' · ' + time;
          const height = scaleMinutes(bottom - start);
          const geometry: CSSProperties = {
            top: scaleMinutes(start - day) + 9, height,
            insetInlineStart: `${column / columns * 100}%`, width: `calc(${100 / columns}% - 4px)`
          };
          return <button className="agenda-event" data-alt={!legend && column % 2 === 1} data-compact={height < 38}
            data-supplement={event.sourceLabel ? '' : undefined} key={event.id} type="button" style={list ? undefined : geometry}
            data-agenda-until={list ? (Date.parse(event.until ?? '') || start + minute) : undefined}
            title={label} aria-label={label} aria-haspopup="dialog"
            onClick={click => openDetails(event, click.currentTarget)}>
            <strong>{title}</strong>
            {event.sourceLabel && <span className="agenda-event-source">{event.sourceLabel}</span>}
            <span>{time}</span>
          </button>;
        })}
        {!list && nowVisible && <div className="agenda-now" aria-hidden="true" style={{ top: scaleMinutes(now - day) + 9 }}>
          <span>{timeLabel.format(now)}</span>
        </div>}
      </div>
    </div>
    {detail && <EventDetails event={detail} day={day} end={end} serviceName={serviceName} onClose={() => {
      setSelected(undefined);
      trigger.current?.focus({ preventScroll: true });
    }} />}
  </>;
}

export function CalendarAgenda({ client, serviceName = 'Calendar', icon, defaultSourceId, preferenceKey, supplement, presentation = 'timeline', cacheKey }: CalendarAgendaProps) {
  const { sources, source, sourceRevision, validFrom, pending, savedSourceUnavailable, select } = useCalendarSources(client, defaultSourceId, preferenceKey, cacheKey);
  const [hidePrimary, setHidePrimary] = useState(false);
  const primaryHidden = hidePrimary;
  const sourceId = primaryHidden ? undefined : source?.id;
  const [now, setNow] = useState(Date.now);
  const today = dayStart(new Date(now));
  const [selected, setSelected] = useState<number>();
  const [jump, setJump] = useState<{ time: number }>();
  const [response, setResponse] = useState<{ client: CalendarAgendaClient; cacheKey?: string; day: number; sourceId: string; sourceRevision?: string; agenda: Agenda }>();
  const [extra, setExtra] = useState<{ supplement: CalendarAgendaSupplement; cacheKey?: string; day: number; agenda: Agenda }>();
  const [revision, setRevision] = useState(0);
  const [authorization, setAuthorization] = useState<{ sourceId: string; pending: boolean; notice?: string }>();
  const currentAuthorization = authorization?.sourceId === sourceId ? authorization : undefined;
  const day = selected ?? today;
  const end = dayStart(new Date(day), 1);
  const cacheEntry = sourceId + ':' + day;
  const fresh = response?.client === client && response.cacheKey === cacheKey && response.day === day && response.sourceId === sourceId && response.sourceRevision === sourceRevision ? response.agenda : undefined;
  // Read the snapshot once per source and day; the fresh response replaces it when it arrives.
  const stored = useMemo(() => sourceId ? cachedAgenda(cacheKey, cacheEntry, validFrom) : undefined, [cacheKey, cacheEntry, sourceId, validFrom]);
  const agenda: Agenda = fresh ?? stored ?? { state: 'loading' };
  const extraEntry = supplement?.cacheId && 'supplement:' + supplement.cacheId + ':' + day;
  const freshExtra = supplement && extra?.supplement === supplement && extra.cacheKey === cacheKey && extra.day === day ? extra.agenda : undefined;
  const storedExtra = useMemo(() => extraEntry ? cachedAgenda(cacheKey, extraEntry) : undefined, [cacheKey, extraEntry]);
  const extraAgenda: Agenda | undefined = supplement && (freshExtra ?? storedExtra ?? { state: 'loading' });

  useEffect(() => {
    const syncClock = () => setNow(Date.now());
    const timer = window.setInterval(syncClock, 30_000);
    const onFocus = () => {
      syncClock();
      setAuthorization(value => value?.pending ? value : undefined);
      setRevision(value => value + 1);
    };
    window.addEventListener('focus', onFocus);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', onFocus); };
  }, []);

  useEffect(() => {
    if (!sourceId || pending) return;
    let active = true;
    void Promise.resolve().then(() => client.readAgenda(sourceId, { start: day, end })).then(
      raw => {
        if (!active) return;
        const next = normalizeAgenda(raw);
        if (cacheKey) storeAgenda(cacheKey, sourceId + ':' + day, next);
        setResponse({ client, cacheKey, day, sourceId, sourceRevision, agenda: next });
      },
      () => { if (active) setResponse({ client, cacheKey, day, sourceId, sourceRevision, agenda: { state: 'unavailable' } }); }
    );
    return () => { active = false; };
  }, [cacheKey, client, day, end, revision, sourceId, sourceRevision, pending]);

  useEffect(() => {
    if (!supplement) return;
    let active = true;
    void Promise.resolve().then(() => supplement.readAgenda({ start: day, end })).then(
      result => {
        if (!active) return;
        const next = normalizeAgenda(result);
        if (cacheKey && supplement.cacheId) storeAgenda(cacheKey, 'supplement:' + supplement.cacheId + ':' + day, next);
        setExtra({ supplement, cacheKey, day, agenda: next });
      },
      () => { if (active) setExtra({ supplement, cacheKey, day, agenda: { state: 'unavailable' } }); }
    );
    return () => { active = false; };
  }, [cacheKey, day, end, revision, supplement]);

  async function authorize() {
    if (!sourceId || !client.authorize) return;
    const attempt = { sourceId, pending: true };
    setAuthorization(attempt);
    let notice = 'Couldn’t open authorization. Try again.';
    try {
      const result = await client.authorize(sourceId) as { state?: string } | null;
      if (result?.state === 'signing-in') notice = 'Finish signing in to Zana in your browser. Authorization opens next.';
      else if (result?.state === 'opened') notice = 'Finish authorization in your browser, then return to Zana.';
    } catch { /* Keep the retry message if the connector cannot open authorization. */ }
    setAuthorization(value => value === attempt ? { sourceId, pending: false, notice } : value);
  }

  function selectDay(date: number) {
    setJump(undefined);
    setSelected(date === today ? undefined : date);
  }

  function jumpToNow() {
    const time = Date.now();
    setNow(time);
    setSelected(undefined);
    setJump({ time });
  }

  const events: DisplayEvent[] = agenda.state === 'connected'
    ? agenda.items.map(item => ({ ...item, id: 'primary:' + item.id, sourceLabel: undefined })) : [];
  if (supplement && extraAgenda?.state === 'connected') {
    for (const item of extraAgenda.items) events.push({
      ...item, id: 'supplement:' + item.id, sourceLabel: supplement.label, href: supplement.eventHref?.(item) ?? item.href
    });
  }
  const legend = supplement && <div className="agenda-sources" aria-label="Meeting sources">
    <span data-off={primaryHidden ? '' : undefined}>{serviceName}{primaryHidden && ' off'}</span>
    <span data-supplement="">{supplement.label}</span>
  </div>;
  const primaryLoading = !primaryHidden && (source || !sources || pending) && agenda.state === 'loading';
  const secondaryLoading = extraAgenda?.state === 'loading';
  const loadingLabel = primaryLoading ? serviceName : secondaryLoading ? supplement?.label : undefined;
  const showTimeline = events.length > 0 || Boolean(!loadingLabel && jump && (agenda.state === 'connected' || supplement));
  const options = sources?.map(item => ({ value: item.id, label: item.label, description: item.description })) ?? [];
  if ((supplement || primaryHidden) && options.length) options.push({ value: primaryOff, label: serviceName + ' off', description: undefined });
  const supplementalFailure = extraAgenda && extraAgenda.state !== 'loading' && extraAgenda.state !== 'connected';
  return <section className="zcc-cockpit-calendar" aria-label={serviceName}>
    <style>{styles}</style>
    <header>
      <h2>{icon && <span className="agenda-logo">{icon}</span>}{day === today ? 'Today’s agenda' : 'Agenda'}</h2>
      {(options.length > 1 || (options.length > 0 && (!source || source.id !== defaultSourceId))) &&
        <div className="agenda-source"><PopoverPicklist ariaLabel="Calendar source" value={primaryHidden ? primaryOff : sourceId ?? ''}
          placeholder="Choose Calendar source" searchable={options.length > 6} triggerClassName="agenda-source-button"
          onChange={id => {
            if (id === sourceId) return;
            setResponse(undefined);
            setAuthorization(undefined);
            setHidePrimary(id === primaryOff);
            if (id !== primaryOff) select(id);
          }} options={options} /></div>}
      <p>{(agenda.state === 'connected' && agenda.account) || serviceName} · {dateLabel.format(day)}</p>
    </header>
    <div className="agenda-toolbar">
      <button type="button" className="agenda-now-button" title="Jump to the current time" disabled={!source && !supplement} onClick={jumpToNow}>
        <Clock3 size={13} aria-hidden="true" /> Now
      </button>
      <div className="agenda-controls" role="group" aria-label="Calendar week">
        <button type="button" aria-label="Previous week" onClick={() => selectDay(dayStart(new Date(day), -7))}><ChevronLeft size={15} /></button>
        <button type="button" onClick={() => selectDay(today)}>Today</button>
        <button type="button" aria-label="Next week" onClick={() => selectDay(dayStart(new Date(day), 7))}><ChevronRight size={15} /></button>
      </div>
    </div>
    <div className="agenda-week" role="group" aria-label="Days of the week">
      {weekDays(day).map(date => <button key={date} type="button" aria-label={fullDate.format(date)}
        aria-current={date === today ? 'date' : undefined} aria-pressed={date === day} onClick={() => selectDay(date)}>
        <span>{weekday.format(date)}</span><strong>{new Date(date).getDate()}</strong>
      </button>)}
    </div>
    {showTimeline
      ? <DayTimeline key={day + ':' + sourceId} events={events} day={day} end={end} now={now} jump={jump}
          legend={legend} list={presentation === 'list'} serviceName={serviceName} />
      : legend}
    {agenda.state === 'connected' && agenda.more && <div className="calendar-state"><p>{serviceName} returned a partial agenda.</p></div>}
    {extraAgenda?.state === 'connected' && extraAgenda.more && <div className="calendar-state"><p>{supplement?.label} returned a partial agenda.</p></div>}
    {loadingLabel && <div className="calendar-stencil" data-partial={events.length > 0}>
      <CockpitStencil label={`Loading ${loadingLabel}…`}
        variant={presentation === 'list' || events.length > 0 ? 'rows' : 'timeline'}
        rows={events.length > 0 ? 1 : 3} />
    </div>}
    {supplementalFailure && <div className="calendar-state">
      <p role="status">{supplement?.label} meetings are unavailable.</p>
      <button type="button" aria-label={'Retry ' + supplement?.label} onClick={() => setRevision(value => value + 1)}><RefreshCw size={13} /> Retry</button>
    </div>}
    {((agenda.state === 'connected' && !agenda.more && (!extraAgenda || extraAgenda.state === 'connected')) ||
      (primaryHidden && extraAgenda?.state === 'connected')) && !events.length && !(extraAgenda?.state === 'connected' && extraAgenda.more) &&
      <div className="calendar-state"><p>No events {day === today ? 'today' : 'on this day'}.</p></div>}
    {!primaryHidden && !pending && sources && !source && <div className="calendar-state"><p role="status">{savedSourceUnavailable
      ? 'Your selected Calendar source is unavailable. Choose an installed source to switch.'
      : sources.length ? 'Choose a Calendar source to display events.' : 'Install a Calendar connector to display events.'}</p></div>}
    {agenda.state === 'unavailable' && <div className="calendar-state">
      <p role="status">{serviceName} is unavailable.</p>
      <button type="button" onClick={() => setRevision(value => value + 1)}><RefreshCw size={13} /> Retry</button>
      {source?.settingsHref && <a href={source.settingsHref}>Open connection settings</a>}
    </div>}
    {(agenda.state === 'disconnected' || agenda.state === 'expired') && <div className="calendar-state">
      {source?.settingsHref
        ? <a href={source.settingsHref}>Open connection settings</a>
        : client.authorize
          ? <button type="button" disabled={currentAuthorization?.pending} onClick={() => void authorize()}>
              {agenda.state === 'expired' ? 'Reconnect ' : 'Authorize '}{serviceName}
            </button>
          : <p role="status">{serviceName} requires a connection.</p>}
      {currentAuthorization?.notice && <p role="status">{currentAuthorization.notice}</p>}
    </div>}
  </section>;
}
