import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { buildSessionCookieValue, mintPublishToken, mintSession, requireSession, requireToken, upsertGithubUser } from '../auth';
import { beginGoogleAuth, completeGoogleLogin, exchangeGoogleIdentity, googleAuthConfig, readGoogleIntent } from '../google-auth';

const origin = 'http://localhost:4321';
const callback = `${origin}/api/auth/google/callback/`;
const dir = mkdtempSync(join(tmpdir(), 'zcc-google-auth-'));

beforeAll(() => {
  const website = join(__dirname, '../..');
  const file = join(dir, 'google.db');
  const db = `file:${file}`;
  const oldMigrations = join(dir, 'legacy');
  cpSync(join(website, 'drizzle/sqlite'), oldMigrations, { recursive: true });
  const journal = join(oldMigrations, 'meta/_journal.json');
  const oldJournal = JSON.parse(readFileSync(journal, 'utf8'));
  oldJournal.entries = oldJournal.entries.slice(0, 2); // Seed the schema before Google identities existed.
  writeFileSync(journal, JSON.stringify(oldJournal));
  const legacy = new Database(file);
  try {
    migrate(drizzle(legacy), { migrationsFolder: oldMigrations });
    legacy.prepare('INSERT INTO users(id,github_id,github_login,created_at) VALUES(?,?,?,?)').run('legacy-user', 42, 'publisher', Date.now());
    legacy.prepare('INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES(?,?,?,?)').run('legacy-session', 'legacy-user', Date.now(), Date.now() + 3_600_000);
  } finally { legacy.close(); }
  execFileSync(process.execPath, [join(website, 'lib/db/migrate.mjs')], { cwd: website, env: { ...process.env, DATABASE_URL: db } });
  vi.stubEnv('DATABASE_URL', db);
  vi.stubEnv('SESSION_SECRET', 'fixture-session-secret');
  vi.stubEnv('PUBLIC_BASE_URL', origin);
  vi.stubEnv('GOOGLE_CLIENT_ID', 'google-fixture-client');
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'google-fixture-secret');
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

function intentFor(returnTo: string) {
  const config = googleAuthConfig()!;
  const started = beginGoogleAuth(config, returnTo);
  const state = started.url.searchParams.get('state')!;
  const cookie = started.cookie.split(';')[0];
  const request = (value: string, header = cookie) => new Request(`${callback}?state=${value}`, { headers: { cookie: header } });
  return { config, started, state, cookie, request, intent: readGoogleIntent(request(state))! };
}

it('requires a configured canonical origin and binds a scoped callback to signed state and PKCE', () => {
  const original = process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_ID;
  expect(googleAuthConfig()).toBeNull();
  process.env.GOOGLE_CLIENT_ID = original;
  const { started, config, state, cookie, request, intent } = intentFor('/connect/?link=google');
  expect(config.redirectUri).toBe(callback);
  expect(started.cookie).toContain('HttpOnly; SameSite=Lax; Path=/api/auth/google/callback/');
  expect(started.url.searchParams.get('scope')).toBe('openid');
  expect(started.url.searchParams.has('access_type')).toBe(false);
  const connector = beginGoogleAuth(config, null, undefined, 'current-user');
  expect(connector.url.searchParams.get('scope')).toBe('openid email https://www.googleapis.com/auth/calendar.events.readonly');
  expect(connector.url.searchParams.get('access_type')).toBe('offline');
  expect(connector.cookie.split('=')[0]).not.toBe(cookie.split('=')[0]);
  expect(started.url.searchParams.get('code_challenge_method')).toBe('S256');
  expect(started.url.searchParams.get('nonce')).toBe(intent.nonce);
  expect(intent.returnTo).toBe('/connect/?link=google');
  expect(readGoogleIntent(request('other-state'))).toBeNull();
  expect(readGoogleIntent(request(state, `${cookie}tampered`))).toBeNull();
  expect(intentFor('//foreign.example/').intent.returnTo).toBe('/dashboard');
});

it('checks a real RSA signature, issuer, audience, nonce and authorized party', async () => {
  const { config, intent } = intentFor('/connect/');
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const key = { ...await exportJWK(publicKey), kid: 'fixture', alg: 'RS256' };
  const sign = (nonce: string, audience: string | string[] = config.clientId, issuer = 'https://accounts.google.com') =>
    new SignJWT({ nonce }).setProtectedHeader({ alg: 'RS256', kid: key.kid }).setIssuer(issuer)
      .setAudience(audience).setSubject('google-subject').setIssuedAt().setExpirationTime('2m').sign(privateKey);
  let token = await sign(intent.nonce);
  let permissions: { scope?: string; refresh_token?: string } = {};
  const fetchStub = vi.fn(async (input: string | URL, options?: RequestInit) => {
    if (String(input) === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [key] });
    expect(String(input)).toBe('https://oauth2.googleapis.com/token');
    expect((options?.body as URLSearchParams).get('code_verifier')).toBe(intent.verifier);
    return Response.json({ id_token: token, ...permissions });
  });
  vi.stubGlobal('fetch', fetchStub);
  expect((await exchangeGoogleIdentity(config, intent, 'fixture-code')).subject).toBe('google-subject');
  permissions = { scope: 'openid', refresh_token: 'identity-only-refresh' };
  const connector = {...intent, calendarUserId:'current-user'};
  expect((await exchangeGoogleIdentity(config, connector, 'fixture-code')).calendar).toBeUndefined();
  permissions = { scope: 'openid https://www.googleapis.com/auth/calendar.events.readonly', refresh_token: 'calendar-refresh' };
  expect((await exchangeGoogleIdentity(config, intent, 'fixture-code')).calendar).toBeUndefined();
  expect((await exchangeGoogleIdentity(config, connector, 'fixture-code')).calendar?.refresh).toBe('calendar-refresh');
  token = await sign('different-nonce');
  await expect(exchangeGoogleIdentity(config, intent, 'fixture-code')).rejects.toThrow('did not match');
  token = await sign(intent.nonce, 'other-audience');
  await expect(exchangeGoogleIdentity(config, intent, 'fixture-code')).rejects.toThrow('aud');
  token = await sign(intent.nonce, [config.clientId, 'other-audience']);
  await expect(exchangeGoogleIdentity(config, intent, 'fixture-code')).rejects.toThrow('did not match');
  token = await sign(intent.nonce, config.clientId, 'https://example.test');
  await expect(exchangeGoogleIdentity(config, intent, 'fixture-code')).rejects.toThrow('iss');
});

it('keeps GitHub attribution and user IDs when linking and rejects identity conflicts', async () => {
  const current = (cookie: string) => requireSession(new Request(`${origin}/connect/`, { headers: { cookie: `zcc_session=${cookie}` } }));
  const { buildSessionCookieValue } = await import('../auth');
  expect(await current(buildSessionCookieValue('legacy-session'))).toMatchObject({ id: 'legacy-user', githubLogin: 'publisher' });
  const db = new Database(join(dir, 'google.db'), { readonly: true });
  try { expect(db.prepare('SELECT user_id FROM auth_identities WHERE issuer=? AND subject=?').get('https://github.com', '42')).toEqual({ user_id: 'legacy-user' }); }
  finally { db.close(); }
  const github = await upsertGithubUser({ githubId: 42, login: 'publisher' });
  expect(github.id).toBe('legacy-user');
  const other = await upsertGithubUser({ githubId: 43, login: 'publisher-two' });
  const linked = await completeGoogleLogin('linked-google', github.id);
  const { hasGoogleIdentity } = await import('../google-auth');
  expect(await hasGoogleIdentity(github.id)).toBe(true);
  expect(await hasGoogleIdentity(other.id)).toBe(false);
  expect(await current(linked.cookieValue)).toMatchObject({ id: github.id, githubLogin: 'publisher' });
  expect(await current((await completeGoogleLogin('linked-google')).cookieValue)).toMatchObject({ id: github.id });
  await expect(completeGoogleLogin('linked-google', other.id)).rejects.toThrow('different link');
  await expect(completeGoogleLogin('second-google', github.id)).rejects.toThrow('different link');
  const googleOnly = await current((await completeGoogleLogin('new-google')).cookieValue);
  expect(googleOnly).toMatchObject({ githubId: null, githubLogin: null });
  expect(await current((await completeGoogleLogin('new-google')).cookieValue)).toMatchObject({ id: googleOnly?.id });
});

it('checks the publisher identity and optional reauthentication age', async () => {
  const account = await upsertGithubUser({ githubId: 105, login: 'fresh-publisher' });
  const session = await mintSession(account.id);
  const request = new Request(origin, { headers: { cookie: 'zcc_session=' + session.cookieValue } });
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 1_000);
  try {
    expect(await requireSession(request, 10_000)).toMatchObject({ id: account.id });
    expect(await requireSession(request, 100)).toBeNull();
    expect(await requireSession(request)).toMatchObject({ id: account.id });
  } finally { clock.mockRestore(); }

  const google = await completeGoogleLogin('token-only-google');
  const user = await requireSession(new Request(origin, { headers: { cookie: 'zcc_session=' + google.cookieValue } }));
  expect(user).toMatchObject({ githubLogin: null });
  // Simulate a previously issued token whose account no longer has a publisher handle.
  const token = await mintPublishToken(user!.id);
  expect(await requireToken(new Request(origin, { headers: { authorization: 'Bearer ' + token.token } }))).toBeNull();
});

it.each([
  'not a url', 'http://connect.example', 'https://user@connect.example',
  'https://:password@connect.example', 'https://connect.example/path',
  'https://connect.example/?q=1', 'https://connect.example/#fragment'
])('rejects an invalid Google callback base %s', base => {
  const previous = process.env.PUBLIC_BASE_URL;
  process.env.PUBLIC_BASE_URL = base;
  try { expect(googleAuthConfig()).toBeNull(); }
  finally { process.env.PUBLIC_BASE_URL = previous; }
});

it('rejects stale, absent and malformed signed Google intents', () => {
  const { request, cookie, state } = intentFor('/connect/');
  expect(readGoogleIntent(new Request(callback))).toBeNull();
  expect(readGoogleIntent(request(state, 'other=value'))).toBeNull();
  const malformed = buildSessionCookieValue(Buffer.from('not-json').toString('base64url'));
  expect(readGoogleIntent(request(state, 'zcc_google_oauth=' + malformed))).toBeNull();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 601_000);
  try { expect(readGoogleIntent(request(state, cookie))).toBeNull(); }
  finally { clock.mockRestore(); }
});

it('rejects an unsuccessful token exchange and malformed or oversized identity tokens', async () => {
  const { config, intent } = intentFor('/connect/');
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ id_token: 42 }))
    .mockResolvedValueOnce(Response.json({ id_token: 'x'.repeat(16_385) }));
  vi.stubGlobal('fetch', fetch);
  await expect(exchangeGoogleIdentity(config, intent, 'code')).rejects.toThrow('did not accept');
  await expect(exchangeGoogleIdentity(config, intent, 'code')).rejects.toThrow('invalid ID token');
  await expect(exchangeGoogleIdentity(config, intent, 'code')).rejects.toThrow('invalid ID token');
});

it('keeps the Google connector separate from login and disconnects only that account', async () => {
  const { calendarScope, saveCalendar, readCalendar, calendarStatus, disconnectCalendar } = await import('../google-calendar');
  const account = await upsertGithubUser({ githubId: 107, login: 'calendar-test' });
  await saveCalendar(account.id, 'calendar-subject', 'fixture@example.test', 'fixture-refresh');
  // The calendar's Google identity is independent from the Zana sign-in identity.
  await completeGoogleLogin('login-subject', account.id);
  expect(await calendarStatus(account.id)).toEqual({state:'connected',account:'fixture@example.test'});
  const fetchCalendar = vi.fn(async (input: URL | string, init: RequestInit) => {
    if (String(input) === 'https://oauth2.googleapis.com/token') {
      expect((init.body as URLSearchParams).get('refresh_token')).toBe('fixture-refresh');
      return Response.json({ access_token: 'fixture-access', scope: calendarScope });
    }
    expect(new URL(input).pathname).toBe('/calendar/v3/calendars/primary/events');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer fixture-access');
    return Response.json({ items: [{ id: 'meeting', start: { date: '2026-12-07' } }] });
  });
  vi.stubGlobal('fetch', fetchCalendar);
  expect(await readCalendar('different-user', 0, 1000)).toEqual({ state: 'disconnected' });
  expect(fetchCalendar).not.toHaveBeenCalled();
  expect(await readCalendar(account.id, 0, 1000)).toMatchObject({ state: 'connected', items: [{title:'Busy', allDay:true}] });
  await disconnectCalendar(account.id);
  expect(await readCalendar(account.id, 0, 1000)).toEqual({ state: 'disconnected' });
});

it('reports expired access and upstream failures and returns bounded calendar details', async () => {
  const { readCalendar, saveCalendar, validCalendarRange } = await import('../google-calendar');
  const account = await upsertGithubUser({githubId:108,login:'agenda-failures'});
  await saveCalendar(account.id, 'agenda-subject', 'user@example.test', 'fixture');
  expect(validCalendarRange(0,9*86400_000)).toBe(false);
  await expect(readCalendar(account.id,100,0)).rejects.toThrow('Invalid calendar range');
  const request = () => readCalendar(account.id,0,1000);
  const fetch = vi.fn();
  vi.stubGlobal('fetch',fetch);
  const originalClient = process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_ID;
  try { expect(await request()).toEqual({state:'unavailable'}); }
  finally { process.env.GOOGLE_CLIENT_ID = originalClient; }
  expect(fetch).not.toHaveBeenCalled();
  fetch.mockResolvedValueOnce(Response.json({error:'invalid_grant'},{status:400}));
  expect(await request()).toEqual({state:'expired'});
  fetch.mockResolvedValueOnce(Response.json({error:'upstream'},{status:503}));
  expect(await request()).toEqual({state:'unavailable'});
  fetch.mockResolvedValueOnce(Response.json({}));
  expect(await request()).toEqual({state:'unavailable'});
  for (const [status, state] of [[401,'expired'],[500,'unavailable']] as const) {
    fetch.mockResolvedValueOnce(Response.json({access_token:'access'})).mockResolvedValueOnce(new Response('',{status}));
    expect(await request()).toEqual({state});
  }
  for (const bad of [{}, {items:[{id:'meeting'}]}, {items:[{start:{date:'2026-12-07'}}]}]) {
    fetch.mockResolvedValueOnce(Response.json({access_token:'access'})).mockResolvedValueOnce(Response.json(bad));
    expect(await request()).toEqual({state:'unavailable'});
  }
  const start = '2026-12-07T14:00:00Z', end = '2026-12-07T14:30:00Z';
  fetch.mockResolvedValueOnce(Response.json({access_token:'access'})).mockResolvedValueOnce(Response.json({
    items:[{status:'cancelled'},{id:'scheduled',summary:'Calendar review',start:{dateTime:start},end:{dateTime:end}}],
    nextPageToken:'next'
  }));
  expect(await request()).toEqual({state:'connected',more:true,items:[{id:'scheduled',title:'Calendar review',when:start,until:end,allDay:false}]});
});
