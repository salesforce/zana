import { makeCalendarTicket } from '../../../../../lib/calendar-handoff';
import { googleAuthConfig } from '../../../../../lib/google-auth';
import { requireSession } from '../../../../../lib/auth';
import { calendarStatus, disconnectCalendar, readCalendar, validCalendarRange } from '../../../../../lib/google-calendar';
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

export async function POST(req: Request) {
  const headers = { 'Cache-Control': 'private, no-store' };
  const origin = googleAuthConfig()?.origin;
  if (!origin || req.headers.get('origin') !== origin)
    return Response.json({state:'unavailable'}, {status:403, headers});
  const user = await requireSession(req);
  if (!user) return Response.json({state:'disconnected'}, {status:401, headers});
  const action = new URL(req.url).searchParams.get('action');
  if (action === 'authorize') return Response.json({ticket:makeCalendarTicket(user.id)}, {headers});
  if (action !== 'disconnect') return Response.json({error:'unknown_action'}, {status:400, headers});
  await disconnectCalendar(user.id);
  return Response.json({state:'disconnected'}, {headers});
}
