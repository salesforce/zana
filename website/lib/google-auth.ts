import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { buildSessionCookieValue, mintSession, verifySessionCookie } from './auth';
import { calendarScope } from './google-calendar';
import { connectReturn } from './connect-return';
import { getDb } from './db';

const ISSUER = 'https://accounts.google.com';
const CALLBACK = '/api/auth/google/callback/';
const KEYS = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'), { timeoutDuration: 5_000 });
const COOKIE = 'zcc_google_oauth';
const MAX_AGE = 600;

export async function hasGoogleIdentity(userId: string): Promise<boolean> {
  const conn = await getDb();
  const identities = conn.schema.authIdentities;
  const match = and(eq(identities.issuer, ISSUER), eq(identities.userId, userId));
  if (conn.dialect === 'pg') {
    const table = conn.schema.authIdentities;
    return (await conn.db.select({ issuer: table.issuer }).from(table).where(match).limit(1)).length > 0;
  }
  const table = conn.schema.authIdentities;
  return Boolean(conn.db.select({ issuer: table.issuer }).from(table).where(match).get());
}

export function googleAuthConfig() {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  const base = process.env.PUBLIC_BASE_URL?.trim();
  if (!clientId || !clientSecret || !base || !process.env.SESSION_SECRET) return null;
  let url: URL;
  try { url = new URL(base); } catch { return null; }
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === 'localhost'))
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
  return { clientId, clientSecret, origin: url.origin, redirectUri: url.origin + CALLBACK, secure: url.protocol === 'https:' };
}

type GoogleConfig = NonNullable<ReturnType<typeof googleAuthConfig>>;
interface Intent {
  state: string;
  nonce: string;
  verifier: string;
  returnTo: string;
  expiresAt: number;
  linkUserId?: string;
  calendarUserId?: string;
}

function intentCookie(value: string, secure: boolean, age = MAX_AGE, calendar = false) {
  return `${calendar ? 'zcc_google_calendar' : COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=${CALLBACK}; Max-Age=${age}${secure ? '; Secure' : ''}`;
}

export function clearGoogleIntent(config: GoogleConfig, calendar = false) {
  return intentCookie('', config.secure, 0, calendar);
}

export function beginGoogleAuth(config: GoogleConfig, returnTo: string | null, linkUserId?: string, calendarUserId?: string) {
  const intent: Intent = {
    state: (calendarUserId ? 'calendar_' : '') + randomBytes(24).toString('base64url'),
    nonce: randomBytes(24).toString('base64url'),
    verifier: randomBytes(32).toString('base64url'),
    returnTo: connectReturn(returnTo),
    expiresAt: Date.now() + MAX_AGE * 1000,
    linkUserId, calendarUserId
  };
  const url = new URL('/o/oauth2/v2/auth', ISSUER);
  url.search = new URLSearchParams({
    client_id: config.clientId, redirect_uri: config.redirectUri, response_type: 'code',
    scope: calendarUserId ? 'openid email ' + calendarScope : 'openid',
    ...(calendarUserId ? { access_type: 'offline' } : {}),
    state: intent.state, nonce: intent.nonce, prompt: calendarUserId ? 'select_account consent' : 'select_account',
    code_challenge: createHash('sha256').update(intent.verifier).digest('base64url'),
    code_challenge_method: 'S256'
  }).toString();
  return { url, cookie: intentCookie(buildSessionCookieValue(Buffer.from(JSON.stringify(intent)).toString('base64url')), config.secure, MAX_AGE, Boolean(calendarUserId)) };
}

export function readGoogleIntent(request: Request): Intent | null {
  const received = new URL(request.url).searchParams.get('state');
  const cookieName = received?.startsWith('calendar_') ? 'zcc_google_calendar' : COOKIE;
  const cookie = request.headers.get('cookie')?.split(';').map(part => part.trim()).find(part => part.startsWith(cookieName + '='));
  if (!received || !cookie) return null;
  const decoded = verifySessionCookie(cookie.slice(cookieName.length + 1));
  if (!decoded) return null;
  try {
    const intent = JSON.parse(Buffer.from(decoded, 'base64url').toString('utf8')) as Intent;
    return intent.state === received && intent.expiresAt > Date.now() ? intent : null;
  } catch { return null; }
}

export async function exchangeGoogleIdentity(config: GoogleConfig, intent: Intent, code: string) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8_000),
    body: new URLSearchParams({
      client_id: config.clientId, client_secret: config.clientSecret, redirect_uri: config.redirectUri,
      grant_type: 'authorization_code', code, code_verifier: intent.verifier
    })
  });
  if (!response.ok) throw new Error('Google did not accept the authorization code');
  const body: { id_token?: unknown; scope?: string; refresh_token?: string } = await response.json();
  if (typeof body.id_token !== 'string' || body.id_token.length > 16_384) throw new Error('Google returned an invalid ID token');
  const { payload } = await jwtVerify(body.id_token, KEYS, {
    issuer: [ISSUER, 'accounts.google.com'], audience: config.clientId, algorithms: ['RS256'],
    requiredClaims: ['sub', 'iat', 'exp', 'nonce'], maxTokenAge: '10 minutes'
  });
  if (payload.nonce !== intent.nonce || !payload.sub || payload.sub.length > 255
    || (payload.azp !== undefined && payload.azp !== config.clientId)
    || (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== config.clientId)) {
    throw new Error('Google identity did not match the sign-in request');
  }
  const calendar = intent.calendarUserId && body.scope?.split(' ').includes(calendarScope) &&
    typeof body.refresh_token === 'string' && body.refresh_token.length > 0
    ? { refresh: body.refresh_token, account: payload.email_verified === true && typeof payload.email === 'string'
      ? payload.email : 'Google account · ' + payload.sub.slice(-6) } : undefined;
  return { subject: payload.sub, calendar };
}

export class GoogleIdentityConflict extends Error {
  constructor() { super('This Google identity or account already has a different link'); }
}

export async function completeGoogleLogin(subject: string, linkUserId?: string) {
  const conn = await getDb();
  const candidate = linkUserId ?? randomUUID();
  let owner: string;
  if (conn.dialect === 'pg') {
    const { users, authIdentities: identities } = conn.schema;
    owner = await conn.db.transaction(async tx => {
      const target = and(eq(identities.issuer, ISSUER), eq(identities.subject, subject));
      const [existing] = await tx.select().from(identities).where(target);
      if (existing) {
        if (linkUserId && existing.userId !== linkUserId) throw new GoogleIdentityConflict();
        return existing.userId;
      }
      if (!linkUserId) await tx.insert(users).values({ id: candidate, createdAt: Date.now() });
      const [added] = await tx.insert(identities).values({ issuer: ISSUER, subject, userId: candidate }).onConflictDoNothing().returning();
      if (added) return candidate;
      if (linkUserId) throw new GoogleIdentityConflict();
      await tx.delete(users).where(eq(users.id, candidate));
      const [winner] = await tx.select().from(identities).where(target);
      if (!winner) throw new Error('Google account is unavailable');
      return winner.userId;
    });
  } else {
    const { users, authIdentities: identities } = conn.schema;
    owner = conn.db.transaction(tx => {
      const existing = tx.select().from(identities).where(and(eq(identities.issuer, ISSUER), eq(identities.subject, subject))).get();
      if (existing) {
        if (linkUserId && existing.userId !== linkUserId) throw new GoogleIdentityConflict();
        return existing.userId;
      }
      if (!linkUserId) tx.insert(users).values({ id: candidate, createdAt: Date.now() }).run();
      const added = tx.insert(identities).values({ issuer: ISSUER, subject, userId: candidate }).onConflictDoNothing().returning().get();
      if (!added) throw new GoogleIdentityConflict();
      return candidate;
    }, { behavior: 'immediate' });
  }
  return mintSession(owner);
}
