import { NextResponse } from 'next/server';
import { requireSession } from '../../../../lib/auth';
import { hasGoogleIdentity } from '../../../../lib/google-auth';

export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'private, no-store, max-age=0', Vary: 'Cookie' };

export async function GET(req: Request) {
  try {
    const user = await requireSession(req);
    if (!user) return NextResponse.json({ user: null }, { headers });
    const username = user.githubLogin;
    if (new URL(req.url).searchParams.get('details') !== '1') {
      return NextResponse.json({ user: { username } }, { headers });
    }
    const providers: string[] = [];
    if (await hasGoogleIdentity(user.id)) providers.push('google');
    if (user.githubId !== null) providers.push('github');
    return NextResponse.json({ user: { username, providers } }, { headers });
  } catch {
    return NextResponse.json({ error: 'session_unavailable' }, { status: 503, headers });
  }
}
