import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../../../lib/auth', () => ({ requireSession: vi.fn() }));
vi.mock('../../../../lib/google-auth', () => ({ hasGoogleIdentity: vi.fn() }));
import { requireSession } from '../../../../lib/auth';
import { hasGoogleIdentity } from '../../../../lib/google-auth';
import { GET } from './route';

afterEach(() => vi.resetAllMocks());

describe('private navigation session', () => {
  it('returns only the authenticated username and prevents shared caching', async () => {
    vi.mocked(requireSession).mockResolvedValue({ id: 'private-id', githubId: 123, githubLogin: 'example-user', avatarUrl: 'https://example.com/avatar', createdAt: 0 });
    const req = new Request('https://zana-ide.com/api/auth/session/', { headers: { Cookie: 'zcc_session=signed-cookie' } });
    const response = await GET(req);
    expect(requireSession).toHaveBeenCalledWith(req);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user: { username: 'example-user' } });
    expect(response.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
    expect(response.headers.get('Vary')).toBe('Cookie');
    expect(response.headers.get('Set-Cookie')).toBeNull();
    expect(hasGoogleIdentity).not.toHaveBeenCalled();
  });

  it('returns only the linked provider names with the opted-in session details', async () => {
    const user = { id: 'private-id', githubId: 123, githubLogin: 'example-user', avatarUrl: null, createdAt: 0 };
    vi.mocked(requireSession).mockResolvedValue(user);
    vi.mocked(hasGoogleIdentity).mockResolvedValue(true);
    const request = new Request('https://zana-ide.com/api/auth/session/?details=1');
    const linked = await GET(request);
    expect(await linked.json()).toEqual({ user: { username: 'example-user', providers: ['google', 'github'] } });
    expect(hasGoogleIdentity).toHaveBeenCalledWith(user.id);
    expect(linked.headers.get('Cache-Control')).toContain('no-store');

    vi.mocked(requireSession).mockResolvedValue({ ...user, githubId: null, githubLogin: null });
    expect(await (await GET(request)).json()).toEqual({ user: { username: null, providers: ['google'] } });

    vi.mocked(requireSession).mockResolvedValue(user);
    vi.mocked(hasGoogleIdentity).mockResolvedValue(false);
    expect(await (await GET(request)).json()).toEqual({ user: { username: 'example-user', providers: ['github'] } });
  });

  it('returns signed-out state for missing or rejected sessions', async () => {
    vi.mocked(requireSession).mockResolvedValue(null);
    const response = await GET(new Request('https://zana-ide.com/api/auth/session/'));
    expect(await response.json()).toEqual({ user: null });
    expect(response.headers.get('Cache-Control')).toContain('no-store');
  });

  it('reports temporary session failures without exposing internals or caching them', async () => {
    vi.mocked(requireSession).mockRejectedValue(new Error('private database error'));
    const response = await GET(new Request('https://zana-ide.com/api/auth/session/'));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'session_unavailable' });
    expect(response.headers.get('Cache-Control')).toContain('no-store');
  });
});
