import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runCli } from '../run-cli.js';

const server = 'http://127.0.0.1:8780';
const command = { name: 'remote-work', pluginId: 'paired-controller' };
const contributions = () => Response.json({ cliCommands: [{ name: 'other', pluginId: 'other' }, command] });
const runId = 'b45a846a-758d-40ba-9160-947054f09142';
const reservation = ['--request-id', runId, '--revision', 'a'.repeat(64)];
const target = ['--target', 'check'];
const run = (args: string[], fetchImpl: typeof fetch, serverUrl = server) =>
  runCli(['node', 'zcc', 'machine', ...args], { fetchImpl, serverUrl });

beforeEach(() => {
  vi.stubEnv('ZCC_PROJECT_ID', 'project');
  vi.stubEnv('ZCC_THREAD_ID', 'thread');
  vi.stubEnv('ZCC_SESSION_ID', undefined);
  vi.stubEnv('ZCC_SESSION_TOKEN', undefined);
  vi.stubEnv('BB_PROJECT_ID', undefined);
  vi.stubEnv('BB_THREAD_ID', undefined);
});
afterEach(() => vi.unstubAllEnvs());

it.each([
  [['providers'], ['targets']],
  [['targets'], ['targets']],
  [['preflight', '--target=check'], ['preflight', ...target]],
  [['create', ...target, ...reservation], ['reserve', ...reservation, ...target]],
  [['reserve', ...reservation], ['reserve', ...reservation]],
  [['list', '--remote'], ['machines']],
  [['list', 'remote', ...target], ['machines', ...target]],
  [['ls', ...target], ['machines', ...target]],
  [['show', '--remote', runId], ['show', runId]],
  [['show', runId, ...target], ['show', runId, ...target]],
  [['suspend', runId, ...target], ['machine', 'suspend', runId, ...target]],
  [['resume', runId], ['machine', 'resume', runId]],
  [['reconcile', ...target, runId], ['machine', 'reconcile', runId, ...target]]
])('routes %j through the installed command and preserves its JSON payload', async (args, argv) => {
  const stdout = '{"ok":true,"target":"check"}\n';
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(contributions())
    .mockResolvedValueOnce(Response.json({ exitCode: 0, stdout, stderr: '' }));
  expect(await run([...args, '--json'], fetchImpl)).toMatchObject({ exitCode: 0, stdout });
  expect(fetchImpl.mock.calls.map(([url, init]) => [String(url), init?.method, init?.redirect])).toEqual([
    [`${server}/api/v1/plugins/contributions`, 'GET', 'error'],
    [`${server}/api/v1/plugins/paired-controller/cli`, 'POST', 'error']
  ]);
  expect(JSON.parse(String(fetchImpl.mock.calls[1][1]?.body))).toEqual({
    projectId: 'project', threadId: 'thread', cwd: process.cwd(), argv: [...argv, '--json']
  });
});

it('resolves missing context from the caller session and never retries a refused or uncertain operation', async () => {
  vi.stubEnv('ZCC_PROJECT_ID', undefined);
  vi.stubEnv('ZCC_SESSION_ID', 'session');
  vi.stubEnv('ZCC_SESSION_TOKEN', 'fixture');
  const reply = { exitCode: 1, stdout: JSON.stringify({ ok: false, error: { code: 'UNCONFIRMED' }, id: runId }), stderr: 'Check show first' };
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ projectId: 'resolved' }))
    .mockResolvedValueOnce(contributions()).mockResolvedValueOnce(Response.json(reply));
  expect(await run(['create', ...reservation], fetchImpl)).toEqual(reply);
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  expect(String(fetchImpl.mock.calls[0][0])).toBe(`${server}/api/v1/sessions/self`);
  expect(JSON.parse(String(fetchImpl.mock.calls[2][1]?.body))).toMatchObject({ projectId: 'resolved', argv: ['reserve', ...reservation] });
});

it.each([
  ['create'], ['reserve', '--request-id', runId], ['create', ...reservation, '--revision', 'again'],
  ['create', ...reservation, '--endpoint', 'private-input'], ['providers', '--key=private-input'],
  ['providers', ...target], ['preflight', '--port', '18796'], ['preflight', '--target='], ['preflight', ...target, ...target],
  ['preflight', '--project', 'other'], ['preflight', ...reservation], ['resume'], ['suspend', runId, 'extra'],
  ['reconcile', '--', runId], ['show', '--remote'], ['show', runId, '--remote=false'], ['show', runId, 'extra'],
  ['list', '--remote', '--remote'], ['list', '--token', 'private-input'], ['remove', runId, '--remote'],
  ['list', 'other'], ['--endpoint=private-input']
].map(args => [args]))('rejects invalid or unsafe %j without sending or echoing values', async args => {
  const fetchImpl = vi.fn();
  const result = await run(args, fetchImpl);
  expect(result.exitCode).toBe(2);
  expect(result.stderr).not.toContain('private-input');
  expect(fetchImpl).not.toHaveBeenCalled();
});

it('requires Project context and refuses external or credential-bearing origins before any session lookup', async () => {
  const fetchImpl = vi.fn();
  vi.stubEnv('ZCC_PROJECT_ID', undefined);
  expect((await run(['providers'], fetchImpl)).stderr).toContain('Project');
  vi.stubEnv('ZCC_SESSION_ID', 'session');
  vi.stubEnv('ZCC_SESSION_TOKEN', 'fixture');
  for (const origin of ['invalid', 'https://example.test', 'http://user:secret@localhost', `${server}/other`]) {
    expect((await run(['providers'], fetchImpl, origin)).stderr).toContain('local Zana');
  }
  expect(fetchImpl).not.toHaveBeenCalled();
});

it.each([[], [command, command], [{ ...command, pluginId: '..' }], [{ name: 'other', pluginId: 'remote-work' }]].map(rows => [rows]))(
  'fails closed without a unique installed command: %j', async cliCommands => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ cliCommands }));
    expect((await run(['list', '--remote'], fetchImpl)).stderr).toContain('remote-work');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  }
);

it('does not fall back to enrolled machines on discovery or execution failure', async () => {
  const offline = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
  expect((await run(['list', '--remote'], offline)).stderr).toContain('offline');
  expect(offline).toHaveBeenCalledTimes(1);
  for (const [response, message] of [
    [Response.json({ message: 'Denied' }, { status: 403 }), 'Denied'],
    [Response.json({ error: { code: 'plugin_cli_output_too_large', message: 'Narrow the query' } }), 'Narrow the query'],
    [Response.json({ exitCode: 0 }), 'Invalid remote-work response']
  ] as const) {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(contributions()).mockResolvedValueOnce(response);
    const result = await run(['show', runId, '--remote'], fetchImpl);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(message);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  }
});

it('treats lost or empty mutation acknowledgements as uncertain and never replays them', async () => {
  const interrupted = new Response(new ReadableStream({ start(controller) { controller.error(new Error('broken body')); } }));
  for (const response of [interrupted, Response.json({ exitCode: 0, stdout: '' }), new Response(null, { status: 502 })]) {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(contributions()).mockResolvedValueOnce(response);
    const result = await run(['reserve', ...reservation], fetchImpl);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Never replace a request ID');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  }
});

it('keeps bare list and show local even when a host name looks like a run ID', async () => {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([])).mockResolvedValueOnce(Response.json({ id: runId }));
  expect((await run(['help'], fetchImpl)).stdout).toContain('machine create');
  expect((await run(['ls'], fetchImpl)).exitCode).toBe(0);
  expect((await run(['show', runId], fetchImpl)).exitCode).toBe(0);
  expect(fetchImpl.mock.calls.map(([url]) => String(url))).toEqual([`${server}/api/v1/hosts`, `${server}/api/v1/hosts/${runId}`]);
});
