import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { getDb } from './db';

export const calendarScope = 'https://www.googleapis.com/auth/calendar.events.readonly';

function key() {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error('Calendar credential storage unavailable');
  return Buffer.from(hkdfSync('sha256', secret, 'zana-connect', 'google-calendar-grants:v1', 32));
}

export function sealCalendarGrant(subject: string, refresh: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(subject));
  const body = Buffer.concat([cipher.update(refresh, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

function openGrant(subject: string, encrypted: string) {
  const bytes = Buffer.from(encrypted, 'base64url');
  const cipher = createDecipheriv('aes-256-gcm', key(), bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from(subject));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
}

export function validCalendarRange(start: number, end: number) {
  return (
    Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    start < end &&
    end - start <= 8 * 86_400_000 &&
    Number.isFinite(new Date(start).getTime()) &&
    Number.isFinite(new Date(end).getTime())
  );
}

async function calendarIdentity(userId: string) {
  const conn = await getDb();
  const table = conn.schema.authIdentities;
  const match = and(eq(table.userId, userId), eq(table.issuer, 'https://accounts.google.com'));
  const [identity] =
    conn.dialect === 'pg'
      ? await conn.db.select().from(conn.schema.authIdentities).where(match).limit(1)
      : conn.db.select().from(conn.schema.authIdentities).where(match).limit(1).all();
  return identity;
}

export async function calendarStatus(userId: string) {
  const identity = await calendarIdentity(userId);
  return { state: identity?.calendarGrant ? 'connected' : 'disconnected' };
}

export async function readCalendar(userId: string, start: number, end: number) {
  if (!validCalendarRange(start, end)) throw new Error('Invalid calendar range');
  const identity = await calendarIdentity(userId);
  if (!identity?.calendarGrant) return { state: 'disconnected' };
  const options = { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000) } as const;
  const clientId = process.env.GOOGLE_CLIENT_ID,
    clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) return { state: 'unavailable' };
  const tokenReply = await fetch('https://oauth2.googleapis.com/token', {
    ...options,
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: openGrant(identity.subject, identity.calendarGrant),
      client_id: clientId,
      client_secret: clientSecret,
    }),
  });
  const token = await tokenReply.json();
  if (!tokenReply.ok || typeof token.access_token !== 'string')
    return { state: token.error === 'invalid_grant' ? 'expired' : 'unavailable' };
  const url = new URL('https://www.googleapis.com/calendar/v3/calendars/primary/events');
  url.search = new URLSearchParams({
    timeMin: new Date(start).toISOString(),
    timeMax: new Date(end).toISOString(),
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: '100',
    fields: 'nextPageToken,items(id,status,summary,start(date,dateTime),end(date,dateTime))',
  }).toString();
  const result = await fetch(url, { ...options, headers: { Authorization: 'Bearer ' + token.access_token } });
  if (!result.ok) return { state: result.status === 401 ? 'expired' : 'unavailable' };
  const page = await result.json();
  if (!Array.isArray(page.items)) return { state: 'unavailable' };
  const items = [];
  for (const event of page.items) {
    if (event.status === 'cancelled') continue;
    const when = event.start?.dateTime ?? event.start?.date;
    if (typeof event.id !== 'string' || typeof when !== 'string' || !Number.isFinite(Date.parse(when)))
      return { state: 'unavailable' };
    items.push({
      id: event.id,
      title: typeof event.summary === 'string' ? event.summary.slice(0, 240) : 'Busy',
      when,
      allDay: !event.start.dateTime,
      until: event.end?.dateTime ?? event.end?.date,
    });
  }
  return { state: 'connected', items, more: Boolean(page.nextPageToken) };
}
