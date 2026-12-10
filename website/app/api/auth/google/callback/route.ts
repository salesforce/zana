import { saveCalendar } from '../../../../../lib/google-calendar';
import { NextResponse } from 'next/server';
import { jsonError, requireSession, sessionCookieHeader } from '../../../../../lib/auth';
import { clearGoogleIntent, completeGoogleLogin, exchangeGoogleIdentity, GoogleIdentityConflict, googleAuthConfig, readGoogleIntent } from '../../../../../lib/google-auth';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const config = googleAuthConfig();
  if (!config) return jsonError('google_unavailable', 'Google sign-in is unavailable', 503);
  const incoming = new URL(req.url);
  const calendarFlow = incoming.searchParams.get('state')?.startsWith('calendar_') === true;
  const withClear = (response: Response) => {
    response.headers.append('Set-Cookie', clearGoogleIntent(config, calendarFlow));
    response.headers.set('Cache-Control', 'no-store');
    return response;
  };
  const intent = readGoogleIntent(req);
  if (!intent) return withClear(jsonError('invalid_state', 'Restart Google sign-in from Zana Connect', 400));
  const calendarResult = (result: 'connected' | 'declined' | 'failed') =>
    withClear(NextResponse.redirect(new URL('/connect/google-calendar/?result=' + result, config.origin), 303));
  if (calendarFlow) {
    if (!intent.calendarUserId || (await requireSession(req))?.id !== intent.calendarUserId)
      return calendarResult('failed');
    if (incoming.searchParams.has('error')) return calendarResult('declined');
    const code = incoming.searchParams.get('code');
    if (!code || code.length > 4096) return calendarResult('failed');
    try {
      const {subject, calendar} = await exchangeGoogleIdentity(config, intent, code);
      if (!calendar) return calendarResult('declined');
      await saveCalendar(intent.calendarUserId, subject, calendar.account, calendar.refresh);
      return calendarResult('connected');
    } catch { return calendarResult('failed'); }
  }
  if (incoming.searchParams.has('error')) return withClear(NextResponse.redirect(new URL(intent.returnTo, config.origin), 303));
  const code = incoming.searchParams.get('code');
  if (!code || code.length > 4096) return withClear(jsonError('invalid_code', 'Missing Google authorization code', 400));
  try {
    if (intent.linkUserId && (await requireSession(req))?.id !== intent.linkUserId) {
      return withClear(jsonError('invalid_session', 'Sign in again before linking Google', 403));
    }
    const { subject } = await exchangeGoogleIdentity(config, intent, code);
    const session = await completeGoogleLogin(subject, intent.linkUserId);
    const res = NextResponse.redirect(new URL(intent.returnTo, config.origin), 303);
    res.headers.append('Set-Cookie', sessionCookieHeader(session.cookieValue, session.expiresAt));
    return withClear(res);
  } catch (error) {
    if (error instanceof GoogleIdentityConflict) return withClear(jsonError('identity_conflict', error.message, 409));
    return withClear(jsonError('google_oauth_failed', 'Google sign-in could not be completed', 502));
  }
}
