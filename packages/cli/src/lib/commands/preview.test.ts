import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runCli } from '../run-cli.js';

const hostId = 'secondary';
const projectId = 'repo';
const environmentId = '4b812018-af5c-4f57-a8df-b7f9aeaa83dc';
const scope = ['--environment', environmentId, '--project', projectId, '--remote'];
const share = { hostId, hostName: 'Builder', port: 5173, status: 'connecting', url: null };
const other = { ...share, hostId: 'primary', hostName: 'Local' };

beforeEach(() => {
  vi.stubEnv('ZCC_SESSION_ID', undefined);
  vi.stubEnv('ZCC_SESSION_TOKEN', undefined);
});
afterEach(() => vi.unstubAllEnvs());

function fixture(reply: unknown, isPrimary = false) {
  const previews: unknown[] = [];
  const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
    switch (new URL(String(input)).pathname) {
      case '/api/v1/projects/repo/environments':
        return Response.json({ environments: [{ id: environmentId, projectId, hostId, workspaceProvisionType: 'personal', status: 'ready', path: '/remote' }] });
      case '/api/v1/projects': return Response.json({ projects: [{ id: projectId, hostId }] });
      case '/api/v1/hosts': return Response.json([{ id: hostId, isPrimary, status: 'connected' }]);
      case '/api/v1/previews':
        previews.push([init?.method, init?.body && JSON.parse(String(init.body))]);
        return reply instanceof Response ? reply : Response.json(reply);
      default: return Response.json({ error: 'Unexpected request' }, { status: 404 });
    }
  });
  const run = (...args: string[]) => runCli(['node', 'zcc', 'terminal', 'preview', ...args], {
    dataDir: '/unused', serverUrl: 'http://fixture.invalid', fetchImpl
  });
  return { run, fetchImpl, previews };
}

it('shares only the explicit port on the registered host and does not invent a URL', async () => {
  const { run, previews } = fixture({ enabled: true, shares: [other, share] });
  const result = await run('expose', '5173', ...scope, '--json');
  expect(JSON.parse(result.stdout)).toEqual({ enabled: true, shares: [share] });
  expect(previews).toEqual([['POST', { hostId, port: 5173 }]]);
});

it('lists only the selected host, then confirms removal even if the same port is shared elsewhere', async () => {
  const { run, previews } = fixture({ enabled: true, shares: [other] });
  expect((await run('shares', ...scope)).stdout).toContain('No shared previews');
  expect((await run('unexpose', '5173', ...scope)).exitCode).toBe(0);
  expect(previews).toEqual([['GET', undefined], ['DELETE', { hostId, port: 5173 }]]);
});

it('shows the private URL supplied by the service', async () => {
  const { run } = fixture({ enabled: true, shares: [{ ...share, status: 'ready', url: 'https://preview.invalid' }] });
  expect((await run('list', ...scope)).stdout).toContain('https://preview.invalid');
});

it.each(['ZCC_SESSION_ID', 'ZCC_SESSION_TOKEN'])('does not attempt operator sharing with %s', async key => {
  vi.stubEnv(key, 'fixture');
  const { run, fetchImpl } = fixture({});
  expect((await run('expose', '5173', ...scope)).exitCode).toBe(5);
  expect(fetchImpl).not.toHaveBeenCalled();
});

it.each([
  ['expose', '5173'], ['expose', '1023', ...scope], ['expose', '65536', ...scope], ['expose', '5173.0', ...scope],
  ['unexpose', '5173', ...scope, '--host'], ['shares', '5173', ...scope], ['expose', '5173', ...scope, '--public']
])('rejects unsafe or ambiguous preview arguments: %s %s', async (...args) => {
  const { run, fetchImpl } = fixture({});
  expect((await run(...args)).exitCode).toBe(2);
  expect(fetchImpl).not.toHaveBeenCalled();
});

it('never falls back to the primary host', async () => {
  const { run, previews } = fixture({}, true);
  expect((await run('expose', '5173', ...scope)).exitCode).not.toBe(0);
  expect(previews).toEqual([]);
});

it.each([
  ['expose', { enabled: true, shares: [other] }], ['expose', { enabled: false, shares: [share] }],
  ['expose', {}], ['unexpose', { enabled: true, shares: [share] }],
  ['expose', Response.json({ error: 'Remote access disabled' }, { status: 409 })]
] as const)('rejects an unconfirmed %s without retrying', async (action, reply) => {
  const { run, previews } = fixture(reply);
  expect((await run(action, '5173', ...scope)).exitCode).not.toBe(0);
  expect(previews).toHaveLength(1);
});
