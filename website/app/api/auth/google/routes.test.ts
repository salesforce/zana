import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GET as callback } from './callback/route';
import { GET as start, POST as link } from './login/route';
import { requireSession } from '../../../../lib/auth';
import { completeGoogleLogin, exchangeGoogleIdentity, GoogleIdentityConflict } from '../../../../lib/google-auth';

vi.mock('../../../../lib/google-calendar', async original => ({
  ...await original<typeof import('../../../../lib/google-calendar')>(), saveCalendar: vi.fn()
}));
vi.mock('../../../../lib/auth', async (original) => ({
  ...await original<typeof import('../../../../lib/auth')>(),
  requireSession: vi.fn()
}));
vi.mock('../../../../lib/google-auth', async (original) => ({
  ...await original<typeof import('../../../../lib/google-auth')>(),
  exchangeGoogleIdentity: vi.fn(),
  completeGoogleLogin: vi.fn()
}));

const origin = 'https://connect.example';
const login = `${origin}/api/auth/google/login/`;
const callbackUrl = `${origin}/api/auth/google/callback/`;
const account = { id: 'publisher', githubId: 10, githubLogin: 'publisher', avatarUrl: null, createdAt: 0 };

beforeEach(() => {
  vi.stubEnv('GOOGLE_CLIENT_ID', 'fixture-client');
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'fixture-secret');
  vi.stubEnv('SESSION_SECRET', 'fixture-session');
  vi.stubEnv('PUBLIC_BASE_URL', origin);
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

function arrival(started: Response, query: Record<string, string>) {
  const state = new URL(started.headers.get('location')!).searchParams.get('state')!;
  const params = new URLSearchParams({ state, ...query });
  const cookie = started.headers.get('set-cookie')!.split(';')[0];
  return new Request(`${callbackUrl}?${params}`, { headers: { cookie } });
}

it('fails closed without a configured provider', async () => {
  vi.stubEnv('GOOGLE_CLIENT_SECRET', '');
  expect((await start(new Request(login))).status).toBe(503);
  expect((await link(new Request(login, { method: 'POST' }))).status).toBe(503);
  expect((await callback(new Request(callbackUrl))).status).toBe(503);
});

it('binds linking to the canonical origin, a fresh GitHub session and the same account', async () => {
  const req = new Request(login, { method: 'POST', headers: { origin } });
  expect((await link(new Request(login, { method: 'POST', headers: { origin: 'https://other.example' } }))).status).toBe(403);
  expect(requireSession).not.toHaveBeenCalled();
  vi.mocked(requireSession).mockResolvedValueOnce(null);
  const confirm = await link(req);
  expect(confirm.status).toBe(303);
  expect(confirm.headers.get('location')).toBe(`${origin}/api/auth/github/login/?returnTo=${encodeURIComponent('/connect/?link=google')}`);
  expect(confirm.headers.get('set-cookie')).toBeNull();
  expect(requireSession).toHaveBeenCalledWith(req, 300_000);
  vi.mocked(requireSession).mockResolvedValueOnce(null);
  const stuck = await link(new Request(`${login}?confirmed=1`, { method: 'POST', headers: { origin } }));
  expect(stuck.status).toBe(303);
  expect(stuck.headers.get('location')).toBe(`${origin}/connect/?link=failed`);
  vi.mocked(requireSession).mockResolvedValueOnce(account);
  const started = await link(req);
  expect(started.status).toBe(303);
  expect(started.headers.get('set-cookie')).toContain('Secure');
  vi.mocked(requireSession).mockResolvedValueOnce({ ...account, id: 'other' });
  expect((await callback(arrival(started, { code: 'one' }))).status).toBe(403);
  expect(exchangeGoogleIdentity).not.toHaveBeenCalled();

  vi.mocked(requireSession).mockResolvedValueOnce(account);
  vi.mocked(exchangeGoogleIdentity).mockResolvedValueOnce({ subject: 'google', calendar: undefined });
  vi.mocked(completeGoogleLogin).mockResolvedValueOnce({ sessionId: 'session', cookieValue: 'signed-session', expiresAt: Date.now() + 3600_000 });
  const completed = await callback(arrival(started, { code: 'two' }));
  expect(completed.status).toBe(303);
  expect(completed.headers.get('location')).toBe(`${origin}/connect/`);
  expect(completed.headers.get('set-cookie')).toContain('zcc_session=signed-session');
  expect(completed.headers.get('set-cookie')).toContain('Max-Age=0');
  expect(completed.headers.get('cache-control')).toBe('no-store');
  expect(completeGoogleLogin).toHaveBeenCalledExactlyOnceWith('google', account.id);
});

it('preserves a local return and handles provider outcomes without leaking errors', async () => {
  const started = await start(new Request(`${login}?returnTo=%2Fprojects%2F`));
  expect(started.status).toBe(302);
  expect((await start(new Request(login))).status).toBe(302);

  const absent = await callback(new Request(callbackUrl));
  expect(absent.status).toBe(400);
  expect(absent.headers.get('set-cookie')).toContain('Max-Age=0');
  const cancelled = await callback(arrival(started, { error: 'access_denied' }));
  expect(cancelled.headers.get('location')).toBe(`${origin}/projects/`);
  expect((await callback(arrival(started, {}))).status).toBe(400);
  expect((await callback(arrival(started, { code: 'x'.repeat(4097) }))).status).toBe(400);
  expect(exchangeGoogleIdentity).not.toHaveBeenCalled();

  vi.mocked(exchangeGoogleIdentity).mockResolvedValueOnce({ subject: 'existing', calendar: undefined });
  vi.mocked(completeGoogleLogin).mockRejectedValueOnce(new GoogleIdentityConflict());
  expect((await callback(arrival(started, { code: 'one' }))).status).toBe(409);

  vi.mocked(exchangeGoogleIdentity).mockRejectedValueOnce(new Error('private provider error'));
  const failure = await callback(arrival(started, { code: 'two' }));
  expect(failure.status).toBe(502);
  expect(await failure.text()).not.toContain('private provider error');
});

it('separates consent from login, binds it to the desktop owner and preserves login on every outcome', async () => {
  const { GET: authorize } = await import('../../../../app/connect/google-calendar/route');
  const { makeCalendarTicket } = await import('../../../../lib/calendar-handoff');
  const { connectReturn } = await import('../../../../lib/connect-return');
  const { saveCalendar } = await import('../../../../lib/google-calendar');
  const ticket = makeCalendarTicket(account.id);
  const path = '/connect/google-calendar/?ticket=' + ticket;
  expect(connectReturn(path)).toBe(path);
  const request = new Request(origin + path);
  vi.mocked(requireSession).mockResolvedValue(null);
  expect(await (await authorize(request)).text()).toContain('Sign in to your Zana account');
  vi.mocked(requireSession).mockResolvedValue({ ...account, id: 'different-user' });
  expect((await authorize(request)).headers.has('location')).toBe(false);
  vi.mocked(requireSession).mockResolvedValue(account);
  const started = await authorize(request);
  const provider = new URL(started.headers.get('location')!);
  expect(provider.searchParams.get('scope')).toBe('openid email https://www.googleapis.com/auth/calendar.events.readonly');
  expect(provider.searchParams.get('prompt')).toContain('consent');
  const cancelled = await callback(arrival(started,{error:'access_denied'}));
  expect(cancelled.headers.get('location')).toContain('result=declined');
  vi.mocked(exchangeGoogleIdentity).mockResolvedValue({subject:'other-google-account',calendar:undefined});
  expect((await callback(arrival(started, {code:'no-calendar'}))).headers.get('location')).toContain('result=declined');
  expect(saveCalendar).not.toHaveBeenCalled();
  vi.mocked(exchangeGoogleIdentity).mockResolvedValue({subject:'other-google-account',calendar:{refresh:'fixture',account:'calendar@example.test'}});
  vi.mocked(requireSession).mockResolvedValueOnce({...account,id:'switched-user'});
  expect((await callback(arrival(started,{code:'switch'}))).headers.get('location')).toContain('result=failed');
  const success = await callback(arrival(started,{code:'consented'}));
  expect(success.headers.get('location')).toContain('result=connected');
  expect(saveCalendar).toHaveBeenCalledExactlyOnceWith(account.id,'other-google-account','calendar@example.test','fixture');
  expect(completeGoogleLogin).not.toHaveBeenCalled();
  expect(success.headers.get('set-cookie')).not.toContain('zcc_session=');
});

it('shows the outcome and asks for a fresh link if the handoff has expired', async () => {
  const {GET: landing} = await import('../../../../app/connect/google-calendar/route');
  const {makeCalendarTicket,matchesCalendarTicket} = await import('../../../../lib/calendar-handoff');
  const ticket = makeCalendarTicket(account.id);
  expect(matchesCalendarTicket('invalid',account.id)).toBe(false);
  const page = async (search:string) => (await landing(new Request(origin + '/connect/google-calendar/?' + search))).text();
  expect(await page('result=connected')).toContain('Google Calendar is connected');
  expect(await page('result=declined')).toContain('authorization was canceled');
  expect(await page('result=failed')).toContain('could not finish');
  vi.spyOn(Date,'now').mockReturnValue(Date.now()+601_000);
  try {
    expect(matchesCalendarTicket(ticket,account.id)).toBe(false);
    expect(await page('ticket='+ticket)).toContain('Authorization link expired');
  } finally { vi.restoreAllMocks(); }
  vi.stubEnv('GOOGLE_CLIENT_SECRET','');
  expect(await page('ticket='+ticket)).toContain('Google Calendar is unavailable');
});
