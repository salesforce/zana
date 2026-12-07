import { afterEach, expect, it, vi } from 'vitest';
import { requireSession } from '../../../../../lib/auth';
import { calendarStatus, disconnectCalendar, readCalendar } from '../../../../../lib/google-calendar';
import { GET, POST } from './route';

vi.mock('../../../../../lib/auth', async original => ({
  ...await original<typeof import('../../../../../lib/auth')>(), requireSession: vi.fn()
}));
vi.mock('../../../../../lib/google-calendar', async (original) => ({
  ...await original<typeof import('../../../../../lib/google-calendar')>(),
  calendarStatus: vi.fn(),
  disconnectCalendar: vi.fn(),
  readCalendar: vi.fn()
}));
afterEach(() => vi.resetAllMocks());
const request = (params: string) => new Request('https://connect.example/api/connectors/google/calendar/?' + params);
const account = { id: 'current-user', githubId: null, githubLogin: null, avatarUrl: null, createdAt: 0 };

it('requires a session and rejects oversized ranges before contacting Google', async () => {
  expect((await GET(request('start=0&end=1000'))).status).toBe(401);
  vi.mocked(requireSession).mockResolvedValue(account);
  expect((await GET(request('start=0&end=900000000'))).status).toBe(400);
  expect(readCalendar).not.toHaveBeenCalled();
});

it('serves uncached events and connection status for the authenticated account', async () => {
  vi.mocked(requireSession).mockResolvedValue(account);
  vi.mocked(calendarStatus).mockResolvedValue({ state: 'disconnected' });
  expect(await (await GET(request('status=1'))).json()).toEqual({ state: 'disconnected' });
  expect(calendarStatus).toHaveBeenCalledWith(account.id);
  expect(readCalendar).not.toHaveBeenCalled();
  vi.mocked(readCalendar).mockResolvedValue({ state: 'connected', items: [], more: false });
  const reply = await GET(request('start=0&end=1000&userId=someone-else'));
  expect(readCalendar).toHaveBeenCalledWith(account.id, 0, 1000);
  expect(reply.headers.get('cache-control')).toContain('no-store');
  expect(await reply.json()).toEqual({ state: 'connected', items: [], more: false });
});

it('requires the desktop origin and a session to start or remove the account connection', async () => {
  vi.stubEnv('PUBLIC_BASE_URL','https://connect.example');
  vi.stubEnv('GOOGLE_CLIENT_ID','fixture');
  vi.stubEnv('GOOGLE_CLIENT_SECRET','fixture');
  vi.stubEnv('SESSION_SECRET','fixture');
  const post = (action:string,origin = 'https://connect.example') => POST(new Request(
    'https://connect.example/api/connectors/google/calendar/?action=' + action, {method:'POST',headers:{origin}}));
  try {
    expect((await post('disconnect','https://another.example')).status).toBe(403);
    expect((await post('authorize')).status).toBe(401);
    vi.mocked(requireSession).mockResolvedValue(account);
    expect((await post('other')).status).toBe(400);
    expect(await (await post('authorize')).json()).toMatchObject({ticket:expect.stringMatching(/^\d{13}\.[\w-]{43}$/)});
    expect(await (await post('disconnect')).json()).toEqual({state:'disconnected'});
    expect(disconnectCalendar).toHaveBeenCalledExactlyOnceWith(account.id);
  } finally { vi.unstubAllEnvs(); }
});
