import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as control from '../control-client.js';
import { runCli, type CliDeps } from '../run-cli.js';

const serverUrl = 'http://127.0.0.1:8780';
const room = '3276de02-0002-4931-80ec-1dc7b7f701bd';
const command = ['node', 'zcc', 'remote-work', 'team', 'watch'];
const plugin = { name: 'remote-work', pluginId: 'paired-controller' };
const bridge = () => vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ cliCommands: [plugin] }));
const reply = (body: unknown, exitCode = 0) => Response.json({ exitCode, stdout: JSON.stringify(body, null, 2) + '\n' });
const watch = (args: string[], fetchImpl: typeof fetch, deps: Partial<CliDeps> = {}) =>
  runCli([...command, ...args], { serverUrl, fetchImpl, ...deps });

beforeEach(() => {
  vi.stubEnv('ZCC_PROJECT_ID', 'project');
  vi.stubEnv('ZCC_THREAD_ID', 'thread');
  vi.stubEnv('ZCC_SESSION_ID', undefined);
  vi.stubEnv('ZCC_SESSION_TOKEN', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('streams compact batches, including heartbeats, with the last delivered cursor and no final duplicate', async () => {
  const stop = new AbortController();
  const batches = [
    { ok: true, team: { id: room, gap: true, events: [{ seq: 2, text: 'first\nsecond' }, { seq: 3 }], cursor: 3 } },
    { team: { events: [], cursor: 3, heartbeat: true } },
    { team: { events: [{ seq: 4 }], cursor: 4 } }
  ];
  const fetchImpl = bridge();
  for (const batch of batches) fetchImpl.mockResolvedValueOnce(reply(batch));
  const lines: string[] = [];
  const result = await watch([room, '--target=ci'], fetchImpl, {
    signal: stop.signal, sleep: async () => {}, onStdout: async line => {
      await Promise.resolve();
      lines.push(line);
      if (lines.length === batches.length) stop.abort();
    }
  });
  expect(lines).toEqual(batches.map(batch => JSON.stringify(batch) + '\n'));
  expect(result).toMatchObject({ exitCode: 130, stdout: '', stderr: expect.stringContaining('cursor 4') });
  expect(fetchImpl).toHaveBeenCalledTimes(4);
  expect(String(fetchImpl.mock.calls[0][0])).toBe(`${serverUrl}/api/v1/plugins/contributions`);
  for (const [index, cursor] of ['0', '3', '3'].entries()) {
    const [url, init] = fetchImpl.mock.calls[index + 1];
    expect(String(url)).toBe(`${serverUrl}/api/v1/plugins/paired-controller/cli`);
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', signal: expect.any(AbortSignal) });
    expect(JSON.parse(String(init?.body))).toEqual({
      projectId: 'project', threadId: 'thread', cwd: process.cwd(), argv: ['team', 'watch', room, cursor, '--target', 'ci', '--json']
    });
  }
});

it('returns exactly one NDJSON line for --once and strips CLI-only flags', async () => {
  const batch = { team: { cursor: 8, events: [], heartbeat: true } };
  const fetchImpl = bridge().mockResolvedValueOnce(reply(batch));
  expect(await watch(['--once', room, '8', '--json'], fetchImpl)).toEqual({ exitCode: 0, stdout: JSON.stringify(batch) + '\n' });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(JSON.parse(String(fetchImpl.mock.calls[1][1]?.body)).argv).toEqual(['team', 'watch', room, '8', '--json']);
});

it('reconnects only the read, resets the backoff after delivery and bounds consecutive retries', async () => {
  const sleep = vi.fn(async () => {});
  const onStdout = vi.fn();
  const fetchImpl = bridge()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(reply({ team: { cursor: 9, events: [{ seq: 9 }] } }))
    .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    .mockResolvedValueOnce(reply({ ok: false, error: { code: 'UNAVAILABLE' } }, 1))
    .mockResolvedValueOnce(reply({ ok: false, error: { code: 'TIMEOUT' } }, 1))
    .mockRejectedValue(new Error('offline'));
  const result = await watch([room, '7', '--target', 'ci'], fetchImpl, { sleep, onStdout });
  expect(result).toMatchObject({ exitCode: 1, stdout: '', stderr: expect.stringContaining('cursor 9') });
  expect(result.stderr).not.toMatch(/unconfirmed/i);
  expect(sleep.mock.calls).toEqual([[250], [250], [500], [1000]]);
  expect(onStdout).toHaveBeenCalledTimes(1);
  expect(fetchImpl.mock.calls.slice(1).map(([, init]) => JSON.parse(String(init?.body)).argv[3])).toEqual(['7', '7', '9', '9', '9', '9']);
});

it('times out an in-flight poll and never reconnects in --once mode', async () => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const deadlines = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(5));
  const fetchImpl = bridge().mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
    init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
  }));
  expect((await watch([room, '2', '--once'], fetchImpl)).stderr).toContain('cursor 2');
  expect(deadlines).toHaveBeenLastCalledWith(15_000);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it('aborts an active request without retry and removes process and pipe listeners', async () => {
  const counts = () => [process.listenerCount('SIGINT'), process.listenerCount('SIGTERM'),
    process.stdout.listenerCount('close'), process.stdout.listenerCount('error')];
  const before = counts();
  const stop = new AbortController();
  const fetchImpl = bridge().mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
    init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
    stop.abort();
  }));
  const result = await watch([room, '19'], fetchImpl, { signal: stop.signal });
  expect(result).toMatchObject({ exitCode: 130, stdout: '', stderr: expect.stringContaining('cursor 19') });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(counts()).toEqual(before);
});

it('does not acknowledge a batch if the consumer disconnects during output', async () => {
  const fetchImpl = bridge().mockResolvedValueOnce(reply({ team: { cursor: 6, events: [{ seq: 6 }] } }));
  const result = await watch([room, '5'], fetchImpl, { onStdout: async () => { throw new Error('EPIPE'); } });
  expect(result).toMatchObject({ exitCode: 1, stdout: '', stderr: expect.stringContaining('cursor 5') });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it('waits for the stdout write callback before polling again and reports the flushed cursor on pipe close', async () => {
  const existing = new Set(process.stdout.listeners('close'));
  const batch = { team: { cursor: 1, events: [{ seq: 1 }] } };
  let flushed = false;
  const write = vi.spyOn(process.stdout, 'write').mockImplementationOnce((_chunk, callback: unknown) => {
    queueMicrotask(() => {
      flushed = true;
      if (typeof callback === 'function') callback();
    });
    return false;
  });
  const fetchImpl = bridge().mockResolvedValueOnce(reply(batch)).mockImplementationOnce(async () => {
    const close = process.stdout.listeners('close').find(listener => !existing.has(listener));
    if (flushed) close?.(false);
    return Response.json({}, { status: 403 });
  });
  const result = await watch([room], fetchImpl);
  expect(write).toHaveBeenCalledWith(`${JSON.stringify(batch)}\n`, expect.any(Function));
  expect(result).toMatchObject({ exitCode: 1, stdout: '', stderr: expect.stringContaining('cursor 1') });
  expect(process.stdout.listeners('close')).toEqual([...existing]);
});

it('interrupts reconnect backoff after a truncated response without sending another poll', async () => {
  const existing = new Set(process.listeners('SIGINT'));
  const response = new Response('');
  vi.spyOn(response, 'text').mockRejectedValueOnce(new Error('connection reset'));
  const fetchImpl = bridge().mockResolvedValueOnce(response);
  const result = await watch([room, '6'], fetchImpl, { sleep: async () => {
    const interrupt = process.listeners('SIGINT').find(listener => !existing.has(listener));
    interrupt?.('SIGINT');
  } });
  expect(result).toMatchObject({ exitCode: 130, stdout: '', stderr: expect.stringContaining('cursor 6') });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(process.listeners('SIGINT')).toEqual([...existing]);
});

it.each([
  [], ['bad-room'], [room, '-1'], [room, '01'], [room, '1e3'], [room, '1.2'], [room, '9007199254740992'], [room, ''], [room, '1', '2'],
  [room, '--once', '--once'], [room, '--target'], [room, '--target='], [room, '--target=--once'],
  [room, '--target', 'ci', '--target=other'], [room, '--token', 'private-input'], [room, '--', '--once']
].map(args => [args]))('rejects invalid arguments %j before discovery', async args => {
  const fetchImpl = vi.fn();
  const result = await watch(args, fetchImpl);
  expect(result.exitCode).toBe(2);
  expect(result.stderr).not.toContain('private-input');
  expect(fetchImpl).not.toHaveBeenCalled();
});

it.each([
  null, {}, { id: 'another-room', events: [], cursor: 4 }, { events: [], cursor: 3 }, { events: [], cursor: 5 },
  { events: [], cursor: '4' }, { events: {}, cursor: 4 },
  { events: [null], cursor: 4 }, { events: [{ seq: 4 }], cursor: 4 }, { events: [{ seq: 5 }], cursor: 6 },
  { events: [{ seq: 5 }, { seq: 5 }], cursor: 5 }, { events: [{ seq: 6 }, { seq: 5 }], cursor: 5 },
  { events: [{ seq: 4.5 }], cursor: 4.5 }, { events: [{ seq: 2 ** 53 }], cursor: 2 ** 53 }
])('refuses invalid or non-resumable batches %j without advancing or retrying', async team => {
  const fetchImpl = bridge().mockResolvedValueOnce(reply({ team }));
  const onStdout = vi.fn();
  const result = await watch([room, '4'], fetchImpl, { onStdout });
  expect(result).toMatchObject({ exitCode: 1, stdout: '', stderr: expect.stringContaining('cursor 4') });
  expect(result.stderr).toContain('Invalid');
  expect(onStdout).not.toHaveBeenCalled();
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it.each([
  [Response.json({ exitCode: 0, stdout: 'private-input' }), 'Invalid'],
  [Response.json({ error: { code: 'bad' } }), 'Invalid'],
  [reply({ ok: false, team: { events: [], cursor: 0 } }), 'Invalid'],
  [reply({ error: { code: 'TARGET_REQUIRED' } }, 1), 'TARGET_REQUIRED'],
  [Response.json({}, { status: 401 }), '401'], [Response.json({}, { status: 403 }), '403']
] as const)('stops on malformed responses and permanent errors %#', async (response, message) => {
  const fetchImpl = bridge().mockResolvedValueOnce(response);
  const result = await watch([room], fetchImpl);
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr).toContain(message);
  expect(result.stderr).not.toContain('private-input');
  expect(result.stdout).toBe('');
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it('keeps discovery local, unambiguous and cancellable', async () => {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ cliCommands: [plugin, plugin] }));
  expect((await watch([room, '--help'], fetchImpl)).stdout).toContain('--once');
  expect((await watch([room], fetchImpl, { signal: AbortSignal.abort() })).exitCode).toBe(130);
  expect((await watch([room], fetchImpl, { serverUrl: 'https://example.org' })).stderr).toContain('local');
  expect(fetchImpl).not.toHaveBeenCalled();
  expect((await watch([room], fetchImpl)).stderr).toContain('Expected one');
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

it('checks the original edit receipt through the paired plugin without resubmitting work', async () => {
  const operation = '3276de02-0002-4931-80ec-1dc7b7f701be';
  const stdout = JSON.stringify({ ok: true, team: { id: room, operation, confirmed: true } });
  vi.spyOn(control, 'isAppRunning').mockReturnValue(true);
  const calls = vi.spyOn(control, 'callControlPlane')
    .mockResolvedValueOnce({ ok: true, value: { cliCommands: [plugin] } })
    .mockResolvedValueOnce({ ok: true, value: { exitCode: 0, stdout } });
  const args = ['receipt', room, operation, '--target', 'ci', '--json'];
  const result = await runCli([...command.slice(0, -1), ...args], { dataDir: '/isolated' });
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout).team.confirmed).toBe(true);
  expect(calls).toHaveBeenCalledTimes(2);
  expect(calls.mock.calls[1][0]).toMatchObject({
    op: 'plugin.cli', args: { id: plugin.pluginId, argv: ['team', ...args], projectId: 'project' }
  });
});
