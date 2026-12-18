import { describe, expect, it } from 'vitest';
import { runCli } from '../run-cli.js';

const environmentId = '322e5527-81bd-4359-8153-9c44d7383026';
const projectId = 'repo';
const hostId = 'secondary';
const scope = ['--environment', environmentId, '--remote'];
const registration = {
  id: environmentId, hostId, projectId, status: 'ready', path: '/server/repo', workspaceProvisionType: 'managed-worktree'
};
const session = {
  id: 'pty', hostId, projectId, workspaceEnvironmentId: environmentId, cwd: registration.path, status: 'running', title: 'Fixture'
};
const local = { ...session, id: 'local-pty', hostId: 'primary' };
const host = { id: hostId, status: 'connected', isPrimary: false };
const listEnvironments = 'GET /api/v1/projects/repo/environments';
const sessions = '/api/v1/terminals';

function fixture(overrides: Record<string, unknown> = {}) {
  let time = 0;
  const routes: Record<string, unknown> = {
    'GET /api/v1/projects': { projects: [{ id: 'other' }, { id: projectId, hostId }] },
    'GET /api/v1/hosts': [host, { id: 'primary', isPrimary: true, status: 'connected' }],
    'GET /api/v1/projects/other/environments': { environments: [] },
    [listEnvironments]: { environments: [registration] },
    [`POST ${sessions}`]: { ok: true, value: session },
    [`GET ${sessions}`]: { sessions: [local, session] },
    [`GET ${sessions}/pty`]: { session },
    [`GET ${sessions}/pty/output`]: { text: 'ready\r\n', truncated: false },
    [`POST ${sessions}/pty/input`]: { ok: true },
    [`POST ${sessions}/pty/close`]: { ok: true },
    ...overrides
  };
  const calls: string[] = [];
  const writes: unknown[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const route = `${init?.method} ${url.pathname}`;
    calls.push(route + url.search);
    if (init?.body) writes.push(JSON.parse(String(init.body)));
    const result = routes[route];
    if (result instanceof Response) return result;
    return Response.json(result ?? { message: `Unexpected ${route}` }, { status: result ? 200 : 404 });
  };
  const run = (...args: string[]) => runCli(['node', 'zcc', 'terminal', ...args], {
    dataDir: '/unused', serverUrl: 'http://fixture.invalid', fetchImpl,
    nowMs: () => time, sleep: async ms => { time += ms; }
  });
  return { calls, writes, run };
}

describe('native remote terminals', () => {
  it('resolves the registered Project and sends an exact host and workspace choice, never a local cwd', async () => {
    const { run, writes } = fixture();
    const result = await run('create', ...scope, '--title', 'Fixture', '--command', 'npm run dev', '--json');
    expect(JSON.parse(result.stdout)).toEqual({ ok: true, value: session });
    expect(writes).toEqual([{
      projectId, hostId, workspace: { kind: 'reuse', environmentId }, title: 'Fixture', profile: 'shell',
      command: 'npm run dev', prompt: 'npm run dev'
    }]);
  });

  it('runs argv as quoted shell words, pins the selected host and forwards output and status', async () => {
    const exited = { ...session, status: 'exited', exitCode: 7 };
    const { run, calls, writes } = fixture({ [`GET ${sessions}/pty`]: { session: exited } });
    const result = await run('run', ...scope, '--project=repo', '--host=secondary', '--json', '--', 'printf', "a'b", '$HOME', '--remote');
    expect(result.exitCode).toBe(7);
    expect(JSON.parse(result.stdout)).toEqual({ session: exited, text: 'ready\r\n', truncated: false });
    expect(writes).toEqual([expect.objectContaining({ command: "'printf' 'a'\\''b' '$HOME' '--remote'" })]);
    expect(calls[0]).toBe(`${listEnvironments}?hostId=secondary`);
  });

  it.each([[0, 0], [-1, 1], [undefined, 1]])('handles terminal exit %s without fabricating success', async (exitCode, expected) => {
    const { run } = fixture({
      [`GET ${sessions}/pty`]: { session: { ...session, status: 'exited', exitCode } },
      [`GET ${sessions}/pty/output`]: { text: 'tail only', truncated: true }
    });
    const result = await run('run', ...scope, '--command', 'pwd');
    expect(result).toMatchObject({ exitCode: expected, stdout: 'tail only' });
    expect(result.stderr).toContain(exitCode === 0 ? 'truncated' : 'without a valid');
  });

  it('times out without closing, re-launching or switching hosts', async () => {
    const { run, writes } = fixture();
    expect(await run('run', ...scope, '--timeout', '1s', '--command=pwd')).toMatchObject({ exitCode: 124, stderr: expect.stringContaining('pty') });
    expect(writes).toHaveLength(1);
  });

  it('filters remote sessions and verifies identity before output, wait, input and close', async () => {
    const { run, writes, calls } = fixture();
    expect(JSON.parse((await run('list', ...scope, '--json')).stdout)).toEqual([session]);
    expect((await run('ls', '--project', 'other')).stdout).toContain('No terminals');
    expect((await run('inspect', ...scope, 'pty')).stdout).toContain(registration.path);
    expect((await run('output', 'pty', ...scope, '--tail-bytes=9')).stdout).toContain('ready');
    expect(calls.at(-1)).toBe(`GET ${sessions}/pty/output?tailBytes=9`);
    expect((await run('wait', ...scope, 'pty', '--contains', 'ready')).exitCode).toBe(0);
    expect((await run('send', 'pty', '--text', '\r', ...scope)).exitCode).toBe(0);
    expect((await run('close', ...scope, 'pty')).stdout).toContain('pty closed');
    expect(writes).toEqual([{ data: '\r' }, {}]);
  });

  it.each(['inspect', 'wait', 'output', 'send', 'close'])('rejects %s on a substituted session', async action => {
    const { run, writes, calls } = fixture({ [`GET ${sessions}/pty`]: { session: { ...local, id: 'pty' } } });
    expect((await run(action, 'pty', ...scope)).stderr).toContain('does not match');
    expect(calls.at(-1)).toBe(`GET ${sessions}/pty`);
    expect(writes).toEqual([]);
  });

  it('permits offline inspection but rejects remote writes on a disconnected host', async () => {
    const { run, writes } = fixture({ 'GET /api/v1/hosts': [{ ...host, status: 'disconnected' }] });
    expect((await run('show', 'pty', ...scope)).stdout).toContain(hostId);
    expect((await run('close', 'pty', ...scope)).exitCode).not.toBe(0);
    expect(writes).toEqual([]);
  });

  it.each([
    ['missing', { [listEnvironments]: { environments: [] } }],
    ['retiring', { [listEnvironments]: { environments: [{ ...registration, status: 'retiring' }] } }],
    ['primary', { 'GET /api/v1/hosts': [{ ...host, isPrimary: true }] }],
    ['disconnected', { 'GET /api/v1/hosts': [{ ...host, status: 'disconnected' }] }],
    ['unbound', { 'GET /api/v1/projects': { projects: [{ id: projectId, hostId: 'primary' }] } }],
    ['SSH', { 'GET /api/v1/projects': { projects: [{ id: projectId, hostId, remote: {} }] } }],
    ['unbounded search', { 'GET /api/v1/projects': { projects: Array(33).fill({ id: 'other' }) } }],
    ['invalid Project', { 'GET /api/v1/projects': { projects: [{}] } }],
    ['refused lookup', { [listEnvironments]: Response.json({ error: 'Forbidden' }, { status: 403 }) }]
  ] as const)('blocks %s before any launch', async (_label, routes) => {
    const { run, writes } = fixture(routes);
    expect((await run('create', ...scope)).exitCode).not.toBe(0);
    expect(writes).toEqual([]);
  });

  it.each([
    ['create'], ['create', '--project=repo', '--remote'], ['create', ...scope, '--host'],
    ['create', ...scope, '--environment=bad'], ['create', '--environment=bad'], ['create', ...scope, '--cwd=/tmp'],
    ['create', ...scope, '--thread=legacy'], ['run', ...scope], ['run', ...scope, '--command', 'pwd', '--', 'pwd'],
    ['run', ...scope, '--command', 'a'.repeat(10001)], ['run', ...scope, '--command=pwd', '--timeout=0'],
    ['show', '--remote'], ['close', 'pty', '--remtoe'], ['send', 'pty', '--text'], ['close', 'pty', '--host=']
  ])('rejects invalid %s options before I/O', async (...args) => {
    const { run, calls } = fixture();
    expect((await run(...args)).exitCode).toBe(2);
    expect(calls).toEqual([]);
  });

  it.each([{ ...session, hostId: 'primary' }, { ...session, workspaceEnvironmentId: undefined }, { ...session, projectId: 'other' }])(
    'does not poll or retry an unconfirmed launch', async value => {
      const { run, calls, writes } = fixture({ [`POST ${sessions}`]: { value } });
      expect((await run('run', ...scope, '--command=pwd')).stderr).toContain('before retrying');
      expect(calls.at(-1)).toBe(`POST ${sessions}`);
      expect(writes).toHaveLength(1);
    }
  );

  it('passes through a refused launch without fallback', async () => {
    const { run, writes } = fixture({ [`POST ${sessions}`]: Response.json({ error: 'Not allowed' }, { status: 403 }) });
    expect((await run('create', ...scope)).exitCode).toBe(5);
    expect(writes).toHaveLength(1);
  });
});
