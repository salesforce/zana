import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runCli } from '../run-cli.js';

const serverUrl = 'http://127.0.0.1:8780';
const plugin = { name: 'remote-work', pluginId: 'fixture' };
const schedule = '1e12271e-53a6-433e-96b1-8380c7c47d63';
const request = '3276de02-0002-4931-80ec-1dc7b7f701bd';
const source = '05724744-f1ee-46c8-939f-9e73ac6feacc';
const revision = 'b'.repeat(64);
const receipt = ['--request-id', request, '--revision', revision];
const prompt = ['--prompt', 'Check the release notes'];
const at = ['--at', '2035-01-02T10:00:00Z'];
const cron = ['--cron', '0 9 * * 1', '--timezone', 'Europe/Zurich'];
const target = ['--target', 'ci'];
const spawn = ['thread', 'spawn', '--remote-target', 'ci'];
const invoke = (args: string[], fetchImpl: typeof fetch) => runCli(['node', 'zcc', ...args], { fetchImpl, serverUrl });

beforeEach(() => {
  vi.stubEnv('ZCC_PROJECT_ID', 'repo');
  vi.stubEnv('ZCC_THREAD_ID', 'thread');
  vi.stubEnv('ZCC_SESSION_ID', undefined);
  vi.stubEnv('ZCC_SESSION_TOKEN', undefined);
});
afterEach(() => vi.unstubAllEnvs());

function bridge() {
  return vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ cliCommands: [plugin] }));
}

it.each([
  [['automation', 'create', ...target, ...receipt, ...prompt, ...at], ['submit', ...receipt, ...prompt, ...at, ...target]],
  [['automation', 'create', ...cron, ...receipt, ...prompt], ['submit', ...receipt, ...prompt, ...cron]],
  [['automation', 'list', '--target=ci'], ['schedules', ...target]],
  [['automation', 'show', schedule], ['show', schedule]],
  [['automation', 'update', schedule, ...receipt, ...prompt], ['update', schedule, ...receipt, ...prompt]],
  [['automation', 'update', ...target, schedule, ...receipt, ...cron], ['update', schedule, ...receipt, ...cron, ...target]],
  [['automation', 'pause', schedule, ...target], ['pause', schedule, ...target]],
  [['automation', 'resume', schedule], ['resume', schedule]],
  [['automation', 'run', schedule, ...receipt], ['run-now', schedule, ...receipt]],
  [['automation', 'runs', schedule], ['history', schedule]],
  [['automation', 'runs'], ['runs']],
  [['automation', 'delete', schedule, '--request-id', request], ['delete', schedule, '--request-id', request]],
  [['automation', 'wait', request, '--timeout=45', ...target], ['wait', request, '--timeout', '45', ...target]],
  [[...spawn, ...receipt, ...prompt], ['submit', ...receipt, ...prompt, ...target]],
  [[...spawn, '--machine', source, ...receipt, ...prompt], ['submit', ...receipt, ...prompt, '--machine', source, ...target]],
  [[...spawn, ...receipt, `--continue-from=${source}`, ...prompt], ['submit', ...receipt, ...prompt, '--continue-from', source, ...target]],
  [[...spawn, ...receipt, ...prompt, '--fork-from', source], ['submit', ...receipt, ...prompt, '--fork-from', source, ...target]],
  [['thread', 'spawn', '--remote-target=ci', ...prompt, '--revision', revision, '--request-id', request],
    ['submit', ...receipt, ...prompt, ...target]]
])('maps %j through the paired plugin without wrapping its response', async (args, argv) => {
  const stdout = JSON.stringify({ ok: true, id: schedule, runId: request }) + '\n';
  const fetchImpl = bridge().mockResolvedValueOnce(Response.json({ exitCode: 0, stdout, stderr: '' }));
  expect(await invoke(['--json', ...args], fetchImpl)).toMatchObject({ exitCode: 0, stdout });
  expect(fetchImpl.mock.calls.map(([url]) => String(url))).toEqual([
    `${serverUrl}/api/v1/plugins/contributions`, `${serverUrl}/api/v1/plugins/fixture/cli`
  ]);
  expect(JSON.parse(String(fetchImpl.mock.calls[1][1]?.body))).toEqual({
    projectId: 'repo', threadId: 'thread', cwd: process.cwd(), argv: [...argv, '--json']
  });
});

it.each([
  ['automation', 'create', ...receipt, ...prompt], ['automation', 'create', ...receipt, ...at],
  ['automation', 'create', ...receipt, ...prompt, ...at, ...cron],
  ['automation', 'create', ...receipt, ...prompt, '--cron', '* * * * *'],
  ['automation', 'create', ...receipt, ...prompt, '--timezone', 'UTC'],
  ['automation', 'update', schedule, ...receipt], ['automation', 'update', schedule, ...prompt],
  ['automation', 'pause'], ['automation', 'resume', schedule, ...receipt],
  ['automation', 'delete', schedule], ['automation', 'delete', schedule, ...receipt],
  ['automation', 'run', schedule, '--request-id', request], ['automation', 'runs', schedule, schedule],
  ['automation', 'list', '--target='], ['automation', 'show', schedule, ...target, '--target=ci'],
  ['automation', 'list', '--endpoint', 'private-input'], ['automation', 'wait', request, '--token=private-input'],
  ['automation', 'submit', ...receipt, ...prompt], ['automation', 'list', '--', 'extra'],
  [...spawn, ...receipt], [...spawn, ...prompt], [...spawn, ...receipt, ...prompt, '--remote'],
  [...spawn, ...receipt, ...prompt, '--environment', request], [...spawn, ...receipt, ...prompt, '--host', 'other'],
  [...spawn, ...receipt, ...prompt, '--project', 'other'], [...spawn, ...receipt, ...prompt, ...target],
  [...spawn, ...receipt, ...prompt, ...at], [...spawn, ...receipt, ...prompt, '--remote-target=other'],
  ['thread', 'spawn', '--remote-target=', ...receipt, ...prompt], [...spawn, ...receipt, '--prompt=--target']
].map(args => [args]))('rejects %j before dispatch, without echoing inputs', async args => {
  const fetchImpl = vi.fn();
  const result = await invoke(args, fetchImpl);
  expect(result.exitCode).toBe(2);
  expect(result.stderr).not.toContain('private-input');
  expect(result.stderr).not.toContain(prompt[1]);
  expect(fetchImpl).not.toHaveBeenCalled();
});

it.each([
  ['--machine', source, '--continue-from', source],
  [`--fork-from=${source}`, '--machine', source],
  ['--continue-from', source, '--fork-from', source],
  ['--machine', source, '--continue-from', source, '--fork-from', source],
  ['--machine', source, `--machine=${source}`],
  ['--continue-from', 'not-a-uuid'], ['--fork-from='], ['--machine']
].map(options => [options]))('refuses invalid remote source options %j before any request', async options => {
  const fetchImpl = vi.fn();
  const result = await invoke([...spawn, ...receipt, ...prompt, ...options], fetchImpl);
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain('--machine UUID | --continue-from UUID | --fork-from UUID');
  expect(fetchImpl).not.toHaveBeenCalled();
});

it.each(['--machine', '--continue-from', '--fork-from'])('keeps %s out of scheduled submissions', async flag => {
  const fetchImpl = vi.fn();
  expect((await invoke(['automation', 'create', ...receipt, ...prompt, ...at, flag, source], fetchImpl)).exitCode).toBe(2);
  expect(fetchImpl).not.toHaveBeenCalled();
});

it('never retries a refused source as a fresh submit', async () => {
  const reply = { exitCode: 1, stdout: '{"ok":false,"error":{"code":"UNAVAILABLE"}}\n' };
  const fetchImpl = bridge().mockResolvedValueOnce(Response.json(reply));
  expect(await invoke([...spawn, ...receipt, ...prompt, '--continue-from', source], fetchImpl)).toMatchObject(reply);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it('refuses an installed command that conflicts with the automation alias', async () => {
  const cliCommands = [plugin, { name: 'automation', pluginId: 'other' }];
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ cliCommands }));
  expect((await invoke(['automation', 'pause', schedule], fetchImpl)).stderr).toContain('conflicts');
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

it('preserves plugin refusals and never falls back to a native spawn or scheduler', async () => {
  const reply = { exitCode: 1, stdout: '{"ok":false,"error":{"code":"TARGET_MISMATCH"}}\n' };
  const fetchImpl = bridge().mockResolvedValueOnce(Response.json(reply));
  expect(await invoke([...spawn, ...receipt, ...prompt], fetchImpl)).toMatchObject(reply);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  const missing = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ cliCommands: [] }));
  expect((await invoke(['automation', 'list'], missing)).stderr).toContain('remote-work');
  expect(missing).toHaveBeenCalledTimes(1);
});

it.each([[...spawn, ...receipt, ...prompt], ['automation', 'run', schedule, ...receipt], ['automation', 'pause', schedule]]
  .map(args => [args]))('does not replay an uncertain %j', async args => {
  const fetchImpl = bridge().mockRejectedValueOnce(new Error('offline'));
  const result = await invoke(args, fetchImpl);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain('Never replace a request ID');
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it('leaves --remote-target after a literal prompt separator with native thread spawn', async () => {
  const thread = { id: 'thread-1', projectId: 'repo', status: 'running' };
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ thread }));
  const result = await invoke(['thread', 'spawn', '--project', 'repo', '--', 'describe', '--remote-target', 'ci'], fetchImpl);
  expect(result.exitCode).toBe(0);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(String(fetchImpl.mock.calls[0][0])).toBe(`${serverUrl}/api/v1/threads`);
  expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body)).prompt).toBe('describe --remote-target ci');
});

it('documents the separate surfaces and never mutates on help', async () => {
  const fetchImpl = vi.fn();
  for (const args of [['automation'], ['automation', 'delete', schedule, '--help'], ['guide', 'automations']]) {
    expect((await invoke(args, fetchImpl)).stdout).toContain('zcc automation run SCHEDULE_ID');
  }
  const threads = (await invoke(['guide', 'threads'], fetchImpl)).stdout;
  expect(threads).toContain('--remote-target ID');
  expect(threads).toContain('--machine UUID | --continue-from UUID | --fork-from UUID');
  expect((await invoke(['guide', 'machines'], fetchImpl)).stdout).toContain('machine preflight');
  expect((await invoke([...spawn, ...receipt, ...prompt, '--help'], fetchImpl)).stdout).toContain('automation create');
  expect(fetchImpl).not.toHaveBeenCalled();
});
