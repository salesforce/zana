import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import Connect from './connect/page';
import Projects from './projects/page';
import Artifacts from './artifacts/page';
import SharedArtifact from './artifacts/share/[id]/page';
import Dashboard from './dashboard/page';
import Privacy from './privacy/page';
import { POST as mint } from './api/tokens/route';
import { listPublishTokens, mintPublishToken, requireSession } from '../lib/auth';

vi.mock('next/headers', () => ({ headers: () => new Headers({ cookie: 'session=fixture' }) }));
vi.mock('../lib/auth', async (original) => ({
  ...await original<typeof import('../lib/auth')>(),
  requireSession: vi.fn(),
  listPublishTokens: vi.fn(),
  mintPublishToken: vi.fn()
}));

const github = { id: 'member', githubId: 19, githubLogin: 'publisher', avatarUrl: null, createdAt: 1 };
const google = { ...github, githubId: null, githubLogin: null };
const artifactId = '01234567-abcd-4abc-abcd-123456789abc';

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

it('passes configured providers and sharing flags to the relevant clients', async () => {
  vi.stubEnv('GOOGLE_CLIENT_ID', '');
  vi.stubEnv('CONNECT_ARTIFACTS', '0');
  expect(Connect().props).toMatchObject({ googleEnabled: false, artifactSharingEnabled: false });
  expect(Projects().props).toMatchObject({ googleEnabled: false });
  expect(Artifacts().props).toMatchObject({ googleEnabled: false });

  vi.stubEnv('GOOGLE_CLIENT_ID', 'fixture');
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'fixture');
  vi.stubEnv('SESSION_SECRET', 'fixture');
  vi.stubEnv('PUBLIC_BASE_URL', 'https://connect.example');
  vi.stubEnv('CONNECT_ARTIFACTS', '1');
  expect(Connect().props).toMatchObject({ googleEnabled: true, artifactSharingEnabled: true });
  expect(Projects().props).toMatchObject({ googleEnabled: true });
  expect(Artifacts().props).toMatchObject({ googleEnabled: true });
  await expect(SharedArtifact({ params: Promise.resolve({ id: '../invalid' }) })).rejects.toThrow(/404/);
  const viewer = await SharedArtifact({ params: Promise.resolve({ id: artifactId }) });
  expect(viewer.props).toEqual({ id: artifactId, googleEnabled: true });
});

it('shows the privacy disclosure and its account controls', () => {
  const html = renderToStaticMarkup(<Privacy />);
  expect(html).toContain('Google sign-in');
  expect(html).toContain('Hosted artifact sharing');
  expect(html).toContain('https://myaccount.google.com/connections');
  expect(html).toContain('mailto:');
});

it('requires a GitHub identity for Marketplace management', async () => {
  const request = () => new Request('https://connect.example/api/tokens/', {
    method: 'POST', body: JSON.stringify({ name: 'Publisher test' })
  });

  vi.mocked(requireSession).mockResolvedValue(null);
  expect(renderToStaticMarkup(await Dashboard())).toContain('Sign in with GitHub');
  expect((await mint(request())).status).toBe(401);

  vi.mocked(requireSession).mockResolvedValue(google);
  expect(renderToStaticMarkup(await Dashboard())).toContain('Sign in to publish plugins');
  expect(listPublishTokens).not.toHaveBeenCalled();
  const response = await mint(request());
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ error: 'github_identity_required' });
  expect(mintPublishToken).not.toHaveBeenCalled();

  vi.mocked(requireSession).mockResolvedValue(github);
  vi.mocked(listPublishTokens).mockResolvedValue([]);
  vi.mocked(mintPublishToken).mockResolvedValue({ token: 'fixture', id: 'token', name: null, prefix: 'fixture', createdAt: 0 });
  expect(renderToStaticMarkup(await Dashboard())).toContain('Publish tokens');
  expect(listPublishTokens).toHaveBeenCalledExactlyOnceWith('member');
  expect((await mint(request())).status).toBe(201);
  expect(mintPublishToken).toHaveBeenCalledExactlyOnceWith('member', 'Publisher test');
});
