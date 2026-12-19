/** `zcc` is the plugin API. The host reads the broker's port and token; this worker never opens the data directory. */
export async function desktopCalendar(zcc, action, args = {}, signal) {
  const dates = new URLSearchParams();
  if (action === 'events') {
    const { start, end } = args;
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start >= end ||
      end - start > 8 * 86_400_000
    )
      throw new Error('Choose a time range of up to eight days.');
    dates.set('start', String(start));
    dates.set('end', String(end));
  }
  try {
    const file = await zcc.sandbox.hostFile('desktop-bridge');
    if (!file) return { state: 'disconnected' };
    const { port, token } = file;
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[\w-]{43}$/.test(token)) throw Error();
    const timeout = AbortSignal.timeout(action === 'connect' ? 610_000 : 30_000);
    const reply = await fetch('http://127.0.0.1:' + port + '/' + action + '?' + dates, {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + token },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (reply.ok) return await reply.json();
  } catch {
    // An unusable file or a failed call reads as unavailable.
  }
  return { state: 'unavailable' };
}

function clip(text, max) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Starter signal for the next timed meeting still ahead (or under way) today. */
export function nextMeetingSignal(items, now = Date.now()) {
  if (!Array.isArray(items)) return null;
  const upcoming = items
    .filter((item) => item && !item.allDay && typeof item.when === 'string')
    .map((item) => ({ ...item, start: Date.parse(item.when), stop: Date.parse(item.until ?? item.when) }))
    .filter((item) => Number.isFinite(item.start) && (item.stop > now || item.start >= now))
    .sort((left, right) => left.start - right.start);
  const next = upcoming[0];
  if (!next) return { value: 'Free', label: 'No more meetings today' };
  const minutes = Math.round((next.start - now) / 60_000);
  const when = minutes <= 0 ? 'now' : minutes < 60 ? `in ${minutes} min` : `in ${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  const time = new Date(next.start).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return {
    value: time,
    label: `${clip(String(next.title || 'Busy'), 56)} · ${when}`,
    ...(minutes <= 15 ? { attention: true } : {}),
  };
}

export default function plugin(zcc, deps = {}) {
  const calendar = deps.desktopCalendar ?? ((action, args, signal) => desktopCalendar(zcc, action, args, signal));
  zcc.ui?.registerStarter?.({
    id: 'next-meeting',
    title: 'Brief me for my next meeting',
    description: 'Your next Google Calendar event today',
    prompt: 'Look at my next Google Calendar meeting today. Tell me who is attending, what it is about, and what I should prepare.',
    icon: 'CalendarClock',
    sources: ['Calendar'],
    order: 20,
    async available({ signal }) {
      return (await calendar('status', {}, signal))?.state === 'connected';
    },
    async signal({ signal }) {
      const now = Date.now();
      const endOfDay = new Date(now);
      endOfDay.setHours(23, 59, 59, 999);
      // Include meetings already under way: they started up to a few hours ago.
      const result = await calendar('events', { start: now - 4 * 3_600_000, end: Math.max(endOfDay.getTime(), now + 60_000) }, signal);
      return result?.state === 'connected' ? nextMeetingSignal(result.items, now) : null;
    },
  });
  zcc.rpc.method('desktop.calendarAgenda', (args) => calendar('events', args));
  zcc.rpc.method('desktop.status', () => calendar('status'));
  zcc.rpc.method('desktop.disconnect', () => calendar('disconnect'));
  zcc.rpc.method('desktop.connect', () => calendar('connect'));
  zcc.agents.registerTool({
    name: 'google_calendar_events',
    desktopOnly: true,
    description:
      'Read events from the signed-in Zana user’s primary Google Calendar. Provide start and end timestamps with offsets, up to eight days apart.',
    parameters: {
      type: 'object',
      properties: {
        start: { type: 'string', format: 'date-time' },
        end: { type: 'string', format: 'date-time' },
      },
      required: ['start', 'end'],
      additionalProperties: false,
    },
    async execute(input, context) {
      const timestamp = (value) =>
        typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/i.test(value) ? Date.parse(value) : NaN;
      const result = await calendar(
        'events',
        { start: timestamp(input.start), end: timestamp(input.end) },
        context.signal,
      );
      if (['disconnected', 'expired'].includes(result.state)) {
        return {...result, message:'To authorize Calendar, open the Sales agenda or Settings → Zana Google Connector and choose Authorize Google Calendar.'};
      }
      return result;
    },
  });
}
