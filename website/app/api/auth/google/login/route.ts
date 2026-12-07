import { NextResponse } from 'next/server';
import { jsonError, requireSession } from '../../../../../lib/auth';
import { beginGoogleAuth, googleAuthConfig } from '../../../../../lib/google-auth';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const config = googleAuthConfig();
  if (!config) return jsonError('google_unavailable', 'Google sign-in is unavailable', 503);
  const { url, cookie } = beginGoogleAuth(config, new URL(req.url).searchParams.get('returnTo') ?? '/connect/', undefined, new URL(req.url).searchParams.get('calendar') === 'connect');
  const res = NextResponse.redirect(url, 302);
  res.headers.append('Set-Cookie', cookie);
  return res;
}

export async function POST(req: Request) {
  const config = googleAuthConfig();
  if (!config) return jsonError('google_unavailable', 'Google sign-in is unavailable', 503);
  if (req.headers.get('origin') !== config.origin) return jsonError('invalid_origin', 'Open account settings to link Google', 403);
  const user = await requireSession(req, 5 * 60_000);
  if (!user?.githubId) return jsonError('github_session_required', 'Sign in again with your existing GitHub account, then link Google', 403);
  const { url, cookie } = beginGoogleAuth(config, '/connect/', user.id);
  const res = NextResponse.redirect(url, 303);
  res.headers.append('Set-Cookie', cookie);
  return res;
}
