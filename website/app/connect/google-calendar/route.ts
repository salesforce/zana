import { NextResponse } from 'next/server';
import { requireSession } from '../../../lib/auth';
import { beginGoogleAuth, googleAuthConfig } from '../../../lib/google-auth';
import { calendarTicketPattern, matchesCalendarTicket } from '../../../lib/calendar-handoff';

export const dynamic = 'force-dynamic';

function page(title: string, content: string) {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Zana</title><style>:root{color-scheme:light dark}body{font:16px/1.55 system-ui;margin:10vh auto;max-width:34rem;padding:1.5rem}h1{font-size:1.55rem}a{display:inline-block;margin:0 1rem .5rem 0}</style><main><small>Zana Google Connector</small><h1>${title}</h1>${content}</main></html>`,
    { headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"} });
}

export async function GET(req: Request) {
  const config = googleAuthConfig();
  if (!config) return page('Google Calendar is unavailable', '<p>Return to Zana and try again later.</p>');
  const query = new URL(req.url).searchParams;
  const result = query.get('result');
  if (result === 'connected') return page('Google Calendar is connected', '<p>Return to your Zana window to see your agenda. You can close this tab.</p>');
  if (result === 'declined') return page('Calendar authorization was canceled', '<p>Return to your agenda. You can authorize Google Calendar there whenever you choose.</p>');
  if (result === 'failed') return page('Calendar authorization could not finish', '<p>Return to Zana and start authorization again.</p>');
  const ticket = query.get('ticket') ?? '';
  if (!calendarTicketPattern.test(ticket) || Number(ticket.split('.')[0]) <= Date.now())
    return page('Authorization link expired', '<p>Return to Zana and select Authorize Google Calendar again.</p>');
  const user = await requireSession(req);
  if (!user || !matchesCalendarTicket(ticket, user.id)) {
    const returnTo = encodeURIComponent('/connect/google-calendar/?ticket=' + ticket);
    return page('Sign in to your Zana account', `<p>Use the same Zana account as the desktop app. You’ll then choose which Google Calendar to connect.</p><a href="/api/auth/google/login/?returnTo=${returnTo}">Continue with Google</a><a href="/api/auth/github/login/?returnTo=${returnTo}">Continue with GitHub</a>`);
  }
  const {url, cookie} = beginGoogleAuth(config, null, undefined, user.id);
  const response = NextResponse.redirect(url, 302);
  response.headers.append('Set-Cookie', cookie);
  response.headers.set('Referrer-Policy','no-referrer');
  response.headers.set('Cache-Control','no-store');
  return response;
}
