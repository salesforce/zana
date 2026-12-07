import { afterEach, expect, it, vi } from 'vitest';
import { requireSession } from '../../../../../lib/auth';
import { calendarStatus, readCalendar } from '../../../../../lib/google-calendar';
import { GET } from './route';

vi.mock('../../../../../lib/auth', () => ({ requireSession: vi.fn() }));
vi.mock('../../../../../lib/google-calendar', async (original) => ({
  ...await original<typeof import('../../../../../lib/google-calendar')>(),
  calendarStatus: vi.fn(),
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
