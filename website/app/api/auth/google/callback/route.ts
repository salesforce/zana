import { NextResponse } from 'next/server';
import { jsonError, requireSession, sessionCookieHeader } from '../../../../../lib/auth';
import { clearGoogleIntent, completeGoogleLogin, exchangeGoogleIdentity, GoogleIdentityConflict, googleAuthConfig, readGoogleIntent } from '../../../../../lib/google-auth';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const config = googleAuthConfig();
  if (!config) return jsonError('google_unavailable', 'Google sign-in is unavailable', 503);
  const withClear = (response: Response) => {
    response.headers.append('Set-Cookie', clearGoogleIntent(config));
    response.headers.set('Cache-Control', 'no-store');
    return response;
  };
  const incoming = new URL(req.url);
  const intent = readGoogleIntent(req);
  if (!intent) return withClear(jsonError('invalid_state', 'Restart Google sign-in from Zana Connect', 400));
  if (incoming.searchParams.has('error')) return withClear(NextResponse.redirect(new URL(intent.returnTo, config.origin), 303));
  const code = incoming.searchParams.get('code');
  if (!code || code.length > 4096) return withClear(jsonError('invalid_code', 'Missing Google authorization code', 400));
  try {
    if (intent.linkUserId && (await requireSession(req))?.id !== intent.linkUserId) {
      return withClear(jsonError('invalid_session', 'Sign in again before linking Google', 403));
    }
    const { subject, grant } = await exchangeGoogleIdentity(config, intent, code);
    const session = await completeGoogleLogin(subject, intent.linkUserId, grant);
    const res = NextResponse.redirect(new URL(intent.returnTo, config.origin), 303);
    res.headers.append('Set-Cookie', sessionCookieHeader(session.cookieValue, session.expiresAt));
    return withClear(res);
  } catch (error) {
    if (error instanceof GoogleIdentityConflict) return withClear(jsonError('identity_conflict', error.message, 409));
    return withClear(jsonError('google_oauth_failed', 'Google sign-in could not be completed', 502));
  }
}
