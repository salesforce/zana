import { requireSession } from '../../../../../lib/auth';
import { calendarStatus, readCalendar, validCalendarRange } from '../../../../../lib/google-calendar';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const reply = (body: object, status = 200) =>
    Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
  const user = await requireSession(req);
  if (!user) return reply({ state: 'disconnected' }, 401);
  const query = new URL(req.url).searchParams;
  if (query.get('status') === '1') return reply(await calendarStatus(user.id));
  const start = Number(query.get('start') ?? NaN),
    end = Number(query.get('end') ?? NaN);
  if (!validCalendarRange(start, end)) return reply({ error: 'invalid_range' }, 400);
  try {
    return reply(await readCalendar(user.id, start, end));
  } catch {
    return reply({ state: 'unavailable' }, 503);
  }
}
