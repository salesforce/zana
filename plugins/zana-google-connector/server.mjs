import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export async function desktopCalendar(action, args = {}, signal) {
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
    const dir = process.env.ZCC_DATA_DIR || process.env.ZCC_CENTER_DIR || join(homedir(), '.zcc');
    const { port, token } = JSON.parse(await readFile(join(dir, 'google-calendar-desktop.json'), 'utf8'));
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[\w-]{43}$/.test(token)) throw Error();
    const timeout = AbortSignal.timeout(action === 'connect' ? 610_000 : 30_000);
    const reply = await fetch('http://127.0.0.1:' + port + '/' + action + '?' + dates, {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + token },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (reply.ok) return await reply.json();
  } catch (error) {
    if (error?.code === 'ENOENT') return { state: 'disconnected' };
  }
  return { state: 'unavailable' };
}

export default function plugin(zcc) {
  zcc.rpc.method('desktop.calendarAgenda', (args) => desktopCalendar('events', args));
  zcc.rpc.method('desktop.status', () => desktopCalendar('status'));
  zcc.rpc.method('desktop.disconnect', () => desktopCalendar('disconnect'));
  zcc.rpc.method('desktop.connect', () => desktopCalendar('connect'));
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
      const result = await desktopCalendar(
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
