import { describe, expect, it } from 'vitest';
import { runCli } from '../run-cli.js';

const projectId = 'repo';
const hostId = 'builder';
const environmentId = '01924fed-e250-4aca-b482-47298e2a76a3';
const registration = {
  id: environmentId, hostId, projectId, status: 'ready', path: '/build/worktrees/repo',
  workspaceProvisionType: 'managed-worktree', branchName: 'zcc/review'
};
const thread = { id: 'thread-1', projectId, hostId, environmentId, status: 'starting' };
const host = { id: hostId, status: 'connected', isPrimary: false };
const project = { id: projectId, hostId };
const path = '/api/v1/projects/repo/environments';
const scope = ['--project', projectId, '--host', hostId];
const spawn = ['thread', 'spawn', projectId, '--environment', environmentId, '--remote', 'review'];

function fixture(overrides: Record<string, unknown> = {}) {
  const requests: string[] = [];
  const writes: unknown[] = [];
  const routes: Record<string, unknown> = {
    'GET /api/v1/hosts': [{ id: 'local', isPrimary: true, status: 'connected' }, host],
    'GET /api/v1/projects': { projects: [project] },
    [`GET ${path}`]: { environments: [registration] },
    [`POST ${path}`]: { ok: true, environment: registration },
    'POST /api/v1/threads': { thread },
    'GET /api/v1/threads/thread-1': { thread: { ...thread, status: 'idle' } },
    'GET /api/v1/threads/thread-1/interactions': { interactions: [] },
    ...overrides
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const route = `${init?.method} ${url.pathname}`;
    requests.push(route + url.search);
    if (init?.body) writes.push(JSON.parse(String(init.body)));
    const data = routes[route];
    if (data instanceof Response) return data;
    return Response.json(data ?? { message: `Unexpected ${route}` }, { status: data ? 200 : 404 });
  };
  const run = (...args: string[]) => runCli(['node', 'zcc', ...args], {
    dataDir: '/unused', serverUrl: 'http://fixture.invalid', fetchImpl
  });
  return { run, requests, writes };
}

describe('native Project environments', () => {
  it('attaches a relative folder and confirms the returned path and machine', async () => {
    const extra = { ...registration, path: '/repo/packages/app', workspaceProvisionType: 'unmanaged' };
    const args = ['environment', 'attach', ...scope, '--folder', 'packages/app', '--json'];
    const ok = fixture({ [`POST ${path}`]: { environment: extra } });
    expect(JSON.parse((await ok.run(...args)).stdout)).toMatchObject(extra);
    expect(ok.writes).toEqual([{ hostId, folder: 'packages/app' }]);
    for (const override of [{ path: '/repo' }, { hostId: 'other' }, { status: 'failed' }]) {
      const bad = fixture({ [`POST ${path}`]: { environment: { ...extra, ...override } } });
      expect((await bad.run(...args)).exitCode).not.toBe(0);
    }
  });

  it('refuses ambiguous targets and unsupported modes before issuing requests', async () => {
    const { run, requests } = fixture();
    for (const args of [
      ['environment', 'attach', '--project', projectId, '--folder', 'red'],
      ['environment', 'attach', ...scope, environmentId, '--folder', 'red'],
      ...['..', '../red', '/red', 'red/.git', 'blue\\a'].map(folder => ['environment', 'attach', ...scope, '--folder', folder]),
      ['agent', 'launch', ...scope, '--environment', environmentId, '--prompt', 'review'],
      ['agent', 'launch', ...scope, '--remote', '--prompt', 'review'],
      ['project', 'files', projectId, '--host', hostId, '--host', hostId],
      ['project', 'paths', projectId, '--environment'],
      ['project', 'content', projectId, '../outside'],
      ['project', 'branches', projectId, '--machine', hostId],
      ['project', 'write', projectId, 'a', '--host', hostId, '--text', 'update'],
      ['project', 'write', projectId, 'a', '--source', 's', '--sha256', 'a'.repeat(64), '--text', 'update']
    ]) expect((await run(...args)).exitCode, JSON.stringify(args)).toBe(2);
    expect(requests).toEqual([]);
  });

  it('refuses an unconfirmed or substituted location even if an older server reports success', async () => {
    const location = { projectId, hostId, environmentId, root: '/repo', sourceId: 's' };
    for (const value of [undefined, { ...location, hostId: 'other' }, { ...location, environmentId: 'other' }, { ...location, projectId: 'other' }]) {
      const { run } = fixture({ 'GET /api/v1/projects/repo/branches': { branches: ['main'], location: value } });
      const result = await run('project', 'branches', projectId, '--host', hostId, '--environment', environmentId);
      expect(result.exitCode).toBe(1);
      expect(result.stdout).not.toContain('main');
    }
  });
  it('creates a worktree on the connected non-primary host and keeps server metadata', async () => {
    const { run, writes } = fixture();
    const result = await run('environment', 'create', ...scope, '--remote', '--branch-slug=review', '--base-branch', 'main', '--json');
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(registration);
    expect(writes).toEqual([{ hostId, workspace: { kind: 'worktree', branchSlug: 'review', baseBranch: 'main' } }]);
  });

  it.each([
    ['attach', [], 'unmanaged'], ['create', ['--kind', 'personal'], 'personal']
  ] as const)('uses %s to provision %s without a thread', async (command, args, kind) => {
    const { run, writes } = fixture({ [`POST ${path}`]: { environment: { ...registration, workspaceProvisionType: kind } } });
    expect((await run('environment', command, ...scope, ...args)).stdout).toContain(registration.path);
    expect(writes).toEqual([{ hostId, workspace: { kind } }]);
  });

  it.each(['reuse', 'attach'])('%s by id pins the registered host without a second checkout', async action => {
    const { run, writes } = fixture();
    expect((await run('environment', action, '--project=repo', environmentId, '--remote')).stdout).toContain(environmentId);
    expect(writes).toEqual([{ hostId, workspace: { kind: 'reuse', environmentId } }]);
  });

  it('lists and shows registrations even when the host is offline, keeping unscoped show as git status', async () => {
    const { run, requests } = fixture({ [`GET /api/v1/environments/${environmentId}/status`]: { dirty: true } });
    expect(JSON.parse((await run('environment', 'list', ...scope, '--json')).stdout)).toEqual([registration]);
    expect((await run('environment', 'ls', ...scope)).stdout).toContain(hostId);
    expect(JSON.parse((await run('environment', 'show', environmentId, ...scope, '--json')).stdout)).toEqual(registration);
    expect((await run('environment', 'show', 'missing', ...scope)).exitCode).toBe(3);
    expect(requests).toEqual(Array(4).fill(`GET ${path}?hostId=builder`));
    expect((await run('environment', 'show', environmentId)).stdout).toContain('dirty');
  });

  it('encodes Project and host IDs and distinguishes empty results from failures', async () => {
    const { run, requests } = fixture({ 'GET /api/v1/projects/a%2Fb/environments': { environments: [] } });
    expect((await run('environment', 'list', '--project=a/b', '--host=a&b')).stdout).toContain('No environments');
    expect(requests).toEqual(['GET /api/v1/projects/a%2Fb/environments?hostId=a%26b']);
  });

  it('leaves the default host to the server for ordinary creation, but rejects a substituted scratch space', async () => {
    const { run, writes } = fixture({
      [`POST ${path}`]: { environment: { ...registration, workspaceProvisionType: 'personal' } }
    });
    expect((await run('environment', 'create', '--project', projectId)).stderr).toContain('before retrying');
    expect(writes).toEqual([{ workspace: { kind: 'worktree' } }]);
  });

  it('still supports reuse on the primary host without --remote', async () => {
    const { run, writes } = fixture({
      'GET /api/v1/hosts': [{ ...host, isPrimary: true }],
      'GET /api/v1/projects': { projects: [{ id: projectId }] }
    });
    const result = await run('thread', 'spawn', ...scope, '--environment', environmentId, '--prompt', 'go');
    expect(result.exitCode).toBe(0);
    expect(writes).toEqual([expect.objectContaining({ hostId, environment: { kind: 'reuse', environmentId } })]);
  });

  it.each([`GET ${path}`, 'GET /api/v1/hosts', 'GET /api/v1/projects'])('preserves a refused %s preflight', async route => {
    const { run, writes } = fixture({ [route]: Response.json({ message: 'Access denied' }, { status: 403 }) });
    expect(await run(...spawn)).toMatchObject({ exitCode: 5, stderr: expect.stringContaining('Access denied') });
    expect(writes).toEqual([]);
  });

  it('keeps environment process controls scoped to the given registration', async () => {
    const process = { pid: 12, command: 'sleep', cwd: '/build' };
    const { run, writes } = fixture({
      [`GET /api/v1/environments/${environmentId}/processes`]: { supported: false },
      [`POST /api/v1/environments/${environmentId}/processes/kill`]: { killed: [process] }
    });
    expect((await run('environment', 'processes', 'list', environmentId)).stdout).toContain('not available');
    expect((await run('environment', 'processes', 'kill', environmentId, '--pid=-1')).exitCode).toBe(2);
    expect((await run('environment', 'processes', 'kill', environmentId, '--pid=12')).stdout).toContain('sleep');
    expect(writes).toEqual([{ pids: [12] }]);
  });

  it('uses standard SDK spawn, infers the host from the registration and preserves the literal tail', async () => {
    const { run, writes, requests } = fixture();
    const result = await run('thread', 'spawn', `--environment=${environmentId}`, projectId, '--provider', 'custom',
      '--remote', '--wait', '--json', '--', 'review', '--host', 'local');
    expect(JSON.parse(result.stdout)).toEqual({ ...thread, status: 'idle' });
    expect(writes).toEqual([expect.objectContaining({
      projectId, hostId, providerId: 'custom', prompt: 'review --host local', origin: 'sdk',
      environment: { kind: 'reuse', environmentId }
    })]);
    expect(requests).toContain('GET /api/v1/threads/thread-1');
  });

  it('allows a registered secondary source and strips target flags from positional prompts', async () => {
    const { run, writes } = fixture({
      'GET /api/v1/projects': { projects: [{ id: projectId, hostId: 'local', sources: [{ hostId, id: 'secondary' }] }] }
    });
    expect((await run(...spawn, '--host', hostId, 'now')).exitCode).toBe(0);
    expect(writes).toEqual([expect.objectContaining({ hostId, projectSourceId: 'secondary', prompt: 'review now' })]);
  });

  it.each([
    ['environment', 'create'], ['environment', 'create', ...scope, '--base-branch'],
    ['environment', 'create', ...scope, '--kind', 'unmanaged', '--branch-slug=x'],
    ['environment', 'create', ...scope, '--kind=unknown'], ['environment', 'attach', ...scope, '--path=/tmp'],
    ['environment', 'reuse', ...scope], ['environment', 'attach', ...scope, ''],
    ['environment', 'list', ...scope, '--host=local'], ['environment', 'create', '--project=repo', '--remote'],
    ['thread', 'spawn', projectId, 'go', '--remote'], ['thread', 'spawn', projectId, 'go', '--environment='],
    ['thread', 'spawn', projectId, 'go', '--environment', 'bad-id'], [...spawn, '--host'],
    [...spawn, '--environment=other'], ['thread', 'spawn', projectId, 'go', '--enviroment=x']
  ])('rejects malformed targets before I/O: %s %s %s', async (...args) => {
    const { run, requests } = fixture();
    expect((await run(...args)).exitCode).toBe(2);
    expect(requests).toEqual([]);
  });

  it.each([
    ['unknown', { environments: [] }], ['malformed', {}],
    ['wrong Project', { environments: [{ ...registration, projectId: 'other' }] }],
    ['wrong host', { environments: [{ ...registration, hostId: 'local' }] }],
    ['retiring', { environments: [{ ...registration, status: 'retiring' }] }],
    ['no path', { environments: [{ ...registration, path: null }] }]
  ])('does not fall back from a %s registration', async (_reason, data) => {
    const { run, writes } = fixture({ [`GET ${path}`]: data });
    expect((await run(...spawn, '--host', hostId)).exitCode).not.toBe(0);
    expect(writes).toEqual([]);
  });

  it.each([
    ['primary', 'hosts', [{ ...host, isPrimary: true }]], ['unknown primary', 'hosts', [{ ...host, isPrimary: undefined }]],
    ['offline', 'hosts', [{ ...host, status: 'disconnected' }]], ['missing', 'hosts', []],
    ['unregistered', 'projects', { projects: [] }], ['SSH', 'projects', { projects: [{ ...project, remote: {} }] }],
    ['scratch fallback', 'projects', { projects: [{ ...project, hostId: 'local', quickAgent: true }] }]
  ])('blocks %s before remote provisioning and launch', async (_reason, route, response) => {
    const { run, writes } = fixture({ [`GET /api/v1/${route}`]: response });
    expect((await run(...spawn)).exitCode).not.toBe(0);
    expect((await run('environment', 'create', ...scope, '--remote')).exitCode).not.toBe(0);
    expect(writes).toEqual([]);
  });

  it('propagates a server refusal without retrying or changing target', async () => {
    const { run, writes } = fixture({
      [`POST ${path}`]: Response.json({ code: 'host-unavailable', message: 'Disconnected' }, { status: 503 }),
      'POST /api/v1/threads': Response.json({ code: 'unknown-environment', message: 'No longer available' }, { status: 404 })
    });
    expect((await run('environment', 'reuse', environmentId, ...scope)).stderr).toContain('host-unavailable');
    expect((await run(...spawn)).stderr).toContain('No longer available');
    expect(writes).toHaveLength(2);
  });

  it('never reports a substituted target as success or polls it', async () => {
    const { run, requests, writes } = fixture({
      [`POST ${path}`]: { environment: { ...registration, id: 'substitute' } },
      'POST /api/v1/threads': { thread: { ...thread, hostId: 'local' } }
    });
    expect((await run('environment', 'reuse', environmentId, ...scope)).stderr).toContain('before retrying');
    expect((await run(...spawn, '--wait')).stderr).toContain(thread.id);
    expect(requests.at(-1)).toBe('POST /api/v1/threads');
    expect(writes).toHaveLength(2);
  });
});
