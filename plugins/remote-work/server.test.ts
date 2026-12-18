import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import type { PluginApprovalRequest } from '@zana-ai/zcc-plugin-sdk/server';
import { chunkSize, Targets } from '../../services/remote-compute/contracts.js';
import { consoleServer } from '../../services/remote-compute/http.js';
import { RemoteWorker } from '../../services/remote-compute/worker.js';
import { standalone } from '../../services/remote-compute/agent.js';
import plugin, { review, type Snapshot } from './server.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length) await cleanups.pop()!();
});

async function setup(access: 'operate' | 'monitor' = 'operate') {
  const targets = new Targets();
  const provider = { identity: 'mock', description: 'Sandbox', submit: vi.fn(async () => 'task'),
    observe: async () => ({ state: 'succeeded' as const, summary: 'Private response' }) };
  const destination = { id: 'build', project: 'app', provider: 'fixture', account: 'demo', settings: {} };
  const revision = targets.add(destination, provider);
  const other = targets.add({ ...destination, project: 'other', id: 'other' }, provider);
  const worker = new RemoteWorker(':memory:', targets);
  const operator = randomBytes(32).toString('hex');
  const server = consoleServer(worker, operator);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  const call = (key: string, path: string, data?: unknown) => fetch(`http://127.0.0.1:${port}/${path}`, {
    method: data ? 'POST' : 'GET', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(data)
  });
  const pair = { label: 'Desk', target: 'build', revision, hours: 1, access };
  const { id, secret } = await (await call(operator, 'pair', pair)).json() as { id: string; secret: string };
  const { zcc, harness } = createFakePluginHost({ pluginId: 'remote-work' });
  zcc.sdk.projects.list = async () => [{ id: 'app', name: 'Storefront' }];
  const push = zcc.sdk.inbox.push = vi.fn(async () => ({ id: 'notice' }));
  plugin(zcc);
  harness.setSettings({ port, deviceKey: secret });
  await new Promise(resolve => setImmediate(resolve));
  cleanups.push(async () => { await harness.dispose(); server.close(); worker.close(); });
  const rpc = (method: string, data?: unknown) => harness.callRpc(`desktop.${method}`, data);
  const approve = async (request: unknown) => harness.approve(((await rpc('review', request)) as PluginApprovalRequest).binding);
  const execute = async (request: unknown) => rpc('execute', { token: await approve(request), request });
  const input = { requestId: randomUUID(), target: 'build', prompt: 'Private instructions', revision };
  const cli = async (...args: string[]) => {
    const reply = await harness.runCli([...args, '--json'], { projectId: 'app' });
    const data = JSON.parse(reply.stdout);
    expect(data.ok).toBe(reply.exitCode === 0);
    expect(reply.stderr).toBe('');
    return data;
  };
  return { rpc, execute, approve, call, pair, worker, id, secret, operator, input, other, harness, zcc, push, port, provider, cli };
}

it('keeps desktop authority out of CLI, requires the registered Project and rejects unsafe arguments', async () => {
  const { cli, harness, input, worker, pair, secret, zcc } = await setup();
  const args = ['submit', '--request-id', input.requestId, '--revision', input.revision, '--prompt', input.prompt];
  expect((await harness.runCli(['--help'])).stdout).toContain('Usage: zcc remote-work');
  expect((await cli('help')).commands.map((command: { name: string }) => command.name)).toEqual(expect.arrayContaining(['update', 'run-now', 'delete', 'history']));
  expect((await cli('id')).requestId).toMatch(/^[a-f0-9-]{36}$/);
  for (const invalid of [['submit'], ['stop', 'bogus'], ['status', 'extra'], ['unknown'], ['wait', input.requestId, '--timeout', '181'],
    [...args, '--at', 'tomorrow'], [...args, '--prompt', 'duplicate'], [...args, '--cron', '* * * * *'], [...args, '--yes'],
    [...args, '--cron', 'junk', '--timezone', 'UTC'], [...args, '--at', '2035-01-01T12:00:00Z', '--cron', '* * * * *', '--timezone', 'UTC']]) {
    expect((await cli(...invalid)).error.code).toBe('INVALID_ARGUMENT');
  }
  expect((await cli(...args)).error.code).toBe('UNAVAILABLE');
  await harness.setSettings({ agentKey: secret });
  expect((await cli(...args)).error.code).toBe('WRONG_GRANT');
  const monitor = worker.pair({ ...pair, access: 'monitor' });
  await harness.setSettings({ agentKey: monitor.secret });
  expect((await cli(...args)).error.code).toBe('READ_ONLY');
  expect((await cli('status')).access).toBe('monitor');
  expect((await harness.runCli(['status'])).exitCode).toBe(1);
  zcc.sdk.projects.list = async () => [{ id: 'other', name: 'Other' }];
  expect((await harness.runCli(['status'], { projectId: 'other' })).stdout).toContain('PROJECT_MISMATCH');
  expect(worker.status().runs).toEqual([]);
});

it('binds team CLI calls to the registered Project and keeps work and device keys separate', async () => {
  const { cli, harness, port, secret } = await setup();
  const workKey = `zrw_${randomBytes(32).toString('hex')}`;
  const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ threads: [] }));
  await harness.setSettings({ agentKey: JSON.stringify([{ target: 'build', secret: workKey }]) });
  const result = await cli('team', 'list');
  expect(result).toMatchObject({ ok: true, team: { threads: [] } });
  expect(JSON.stringify(result)).not.toContain(workKey);
  expect(request).toHaveBeenCalledWith(`http://127.0.0.1:${port}/device/team`, expect.objectContaining({
    method: 'POST', redirect: 'error', headers: expect.objectContaining({ authorization: `Bearer ${workKey}` })
  }));
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({ command: { action: 'list' }, target: 'build', project: 'app' });
  expect((await cli('status')).ok).toBe(false);
  expect((await cli('team', 'list', '--target', 'other')).error.code).toBe('TARGET_MISMATCH');
  await harness.setSettings({ agentKey: secret });
  expect((await cli('team', 'list', '--target', 'build')).ok).toBe(false);
  expect(request).toHaveBeenCalledTimes(1);
});

it('discovers only matching Project grants and never switches destinations on failure', async () => {
  const { worker, input, cli, pair, other, harness, provider } = await setup();
  const revision = worker.targets.add({ id: 'review', provider: 'github', project: 'app', account: 'test', settings: {} }, { ...provider, agent: 'copilot' });
  const first = worker.pair({ ...pair, access: 'agent' });
  const second = worker.pair({ ...pair, access: 'agent', target: 'review', revision });
  const foreign = worker.pair({ ...pair, access: 'agent', target: 'other', revision: other });
  const grants = [{ target: 'build', secret: first.secret }, { target: 'review', secret: second.secret }, { target: 'other', secret: foreign.secret }];
  await harness.setSettings({ agentKey: JSON.stringify(grants) });
  const seen = await cli('targets');
  expect(seen).toMatchObject({ unavailable: 1, targets: [{ target: { id: 'build' } }, { target: { provider: 'github', agent: 'copilot' } }] });
  expect(JSON.stringify(seen)).not.toContain('rw1.');
  const args = ['submit', '--request-id', input.requestId, '--revision', revision, '--prompt', 'Check it'];
  expect((await cli(...args)).error.code).toBe('TARGET_REQUIRED');
  expect((await cli(...args, '--target', 'other')).error.code).toBe('PROJECT_MISMATCH');
  expect((await cli(...args, '--target', 'missing')).error.code).toBe('TARGET_MISMATCH');
  expect((await cli(...args, '--target', 'build')).error.code).toBe('STALE_DESTINATION');
  expect((await cli(...args, '--target', 'review', '--target', 'build')).error.code).toBe('INVALID_ARGUMENT');
  expect(worker.status().runs).toEqual([]);
  expect((await cli(...args, '--target', 'review')).target).toBe('review');
  expect((await cli('runs', '--target', 'build')).runs).toEqual([]);
  worker.revoke(second.id);
  expect((await cli('targets')).unavailable).toBe(2);
  expect((await cli(...args, '--target', 'review')).error.code).toBe('UNAVAILABLE');
  expect((await cli('runs')).error.code).toBe('TARGET_REQUIRED');
  await harness.setSettings({ agentKey: JSON.stringify([{ target: 'review', secret: first.secret }]) });
  expect((await cli('status')).error.code).toBe('TARGET_MISMATCH');
  expect((await cli('targets')).error.code).toBe('UNAVAILABLE');
  await harness.setSettings({ agentKey: JSON.stringify([grants[0], grants[0]]) });
  expect((await cli('status')).error.code).toBe('UNAVAILABLE');
  expect(worker.status().runs).toHaveLength(1);
});

it('scopes machine recovery, quotas and bounded exports to the grant that created the run', async () => {
  const { worker, cli, harness, input, call, pair, secret, rpc } = await setup();
  let state: 'ready' | 'paused' | 'released' = 'ready';
  const patch = randomBytes(chunkSize + 22);
  const submit = vi.fn(async () => 'task');
  const suspend = vi.fn(async () => { state = 'paused'; });
  const preflight = vi.fn(async () => {});
  const revision = worker.targets.add({ id: 'cloud', provider: 'modal', project: 'app', account: 'demo', settings: {} }, {
    agent: 'claude',
    identity: 'sandbox', description: 'fixture', preflight, submit, observe: async () => ({ state: 'succeeded' }), machine: {
      leaseMinutes: 15, create: async () => 'box', inspect: async () => state, reconcile: async () => 'box', suspend,
      resume: async () => { state = 'ready'; }, release: async () => { state = 'released'; },
      artifact: async (_operation, kind) => kind === 'patch' ? patch : Buffer.alloc(0)
    }
  });
  const target = { ...pair, target: 'cloud', revision };
  const grant = worker.pair({ ...target, access: 'compute' });
  const other = worker.pair({ ...target, access: 'compute' });
  const ordinary = worker.pair({ ...target, access: 'agent' });
  const monitor = worker.pair({ ...target, access: 'monitor' });
  await harness.setSettings({ agentKey: grant.secret, deviceKey: grant.secret });
  await expect(rpc('status')).rejects.toThrow();
  const id = input.requestId;
  const send = (key: string, command: unknown) => call(key, 'device/command', command);
  const pause = { action: 'machine', operation: 'suspend', id, machine: 'ready', phase: 'running' };
  expect(await cli('preflight')).toMatchObject({ ready: true, target: { agent: 'claude', machine: true, leaseMinutes: 15 } });
  expect(worker.usage().attempts).toBe(0);
  expect(submit).not.toHaveBeenCalled();
  preflight.mockRejectedValueOnce(new Error('secret detail'));
  expect(await cli('preflight')).toMatchObject({ ok: false, reason: 'provider-unavailable' });
  const allocation = randomUUID();
  const reserve = ['reserve', '--request-id', allocation, '--revision', revision];
  expect((await cli(...reserve, '--prompt', 'no')).error.code).toBe('INVALID_ARGUMENT');
  expect((await cli(...reserve)).kind).toBe('reservation');
  expect((await cli(...reserve)).id).toBe(allocation);
  await worker.tick();
  expect((await cli('wait', allocation)).run).toMatchObject({ phase: 'available', reservation: true, machine: 'ready' });
  expect(submit).not.toHaveBeenCalled();
  const attach = ['submit', '--request-id', id, '--revision', revision, '--machine', allocation, '--prompt', 'Inspect'];
  expect((await cli(...attach, '--at', '2030-01-01T09:00:00Z')).error.code).toBe('INVALID_ARGUMENT');
  expect((await cli(...attach)).ok).toBe(true);
  expect((await cli(...attach)).ok).toBe(true);
  expect((await cli('show', allocation)).run.attachedRun).toBe(id);
  expect((await cli('submit', '--request-id', randomUUID(), '--revision', revision, '--machine', allocation, '--prompt', 'Again')).error.code).toBe('ADMISSION_REFUSED');
  expect((await cli('preflight')).reason).toBe('target-busy');
  await worker.tick();
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ allocationId: allocation, requestId: id, resourceId: 'box', prompt: 'Inspect' }));
  expect((await cli('machines')).machines).toMatchObject([{ id, machine: 'ready' }]);
  for (const key of [other.secret, ordinary.secret, monitor.secret, secret]) expect((await send(key, pause)).status).toBe(403);
  for (const change of [{ phase: 'waiting' }, { machine: 'paused' }, { operation: 'release' }]) {
    expect((await send(grant.secret, { ...pause, ...change })).status).toBe(403);
  }
  expect(suspend).not.toHaveBeenCalled();
  suspend.mockRejectedValueOnce(new Error('Lost reply'));
  expect((await cli('machine', 'suspend', id)).error.code).toBe('UNCONFIRMED');
  expect((await cli('show', id)).run.machine).toBe('unknown');
  expect((await cli('machine', 'reconcile', id)).ok).toBe(true);
  expect((await cli('machine', 'suspend', id)).ok).toBe(true);
  expect((await cli('machine', 'suspend', id)).error.code).toBe('UNAVAILABLE');
  worker.freeze(true);
  expect((await cli('machine', 'resume', id)).error.code).toBe('UNAVAILABLE');
  expect((await cli('preflight')).reason).toBe('frozen');
  worker.freeze(false);
  expect((await cli('machine', 'resume', id)).ok).toBe(true);
  expect(worker.usage().attempts).toBe(2);
  expect((await cli('artifact', id, 'log')).error.code).toBe('NOT_FOUND');
  await worker.tick();
  expect((await cli('show', id)).run.artifacts).toEqual(['patch', 'log']);
  expect((await cli('result', id)).result.state).toBe('succeeded');
  expect((await cli('machine', 'resume', id)).error.code).toBe('UNAVAILABLE');
  await worker.act(id, 'release');
  expect((await cli('machines')).machines).toEqual([]);
  const first = await cli('artifact', id, 'patch');
  expect(first).toMatchObject({ offset: 0, next: chunkSize, size: patch.length, sha256: createHash('sha256').update(patch).digest('hex'), untrusted: true });
  const last = await cli('artifact', id, 'patch', '--offset', String(first.next));
  expect(last.next).toBeNull();
  expect(Buffer.concat([Buffer.from(first.base64, 'base64'), Buffer.from(last.base64, 'base64')])).toEqual(patch);
  expect((await cli('artifact', id, 'log')).size).toBe(0);
  expect((await cli('artifact', id, 'patch', '--offset', '-1')).error.code).toBe('INVALID_ARGUMENT');
  expect((await cli('artifact', id, 'preview')).error.code).toBe('INVALID_ARGUMENT');
  for (const query of [{ id, kind: 'preview', offset: 0 }, { id, kind: 'patch', offset: patch.length + 1 }, { id, kind: 'patch', offset: -1 }]) {
    expect((await call(grant.secret, 'device/artifact', query)).status).toBe(403);
  }
  for (const key of [monitor.secret, other.secret, ordinary.secret]) {
    expect((await call(key, 'device/artifact', { id, kind: 'patch', offset: 0 })).status).toBe(403);
  }
  expect(submit).toHaveBeenCalledTimes(1);
});

it('continues one owned checkout across jobs, preserves history and never silently forks', async () => {
  const { worker, cli, harness, input, pair, call } = await setup();
  let state: 'ready' | 'paused' = 'ready';
  const create = vi.fn(async () => 'box');
  const resume = vi.fn(async () => { state = 'ready'; });
  const submit = vi.fn(async () => 'task');
  const revision = worker.targets.add({ id: 'cloud', provider: 'modal', project: 'app', account: 'demo', settings: {} }, {
    agent: 'claude',
    identity: 'sandbox', description: 'fixture', submit, observe: async () => ({ state: 'succeeded' }), machine: {
      leaseMinutes: 15, persistentCheckout: true, create, inspect: async () => state, reconcile: async () => 'box',
      suspend: async () => { state = 'paused'; }, resume, release: async () => {}, artifact: async operation => Buffer.from(operation.requestId)
    }
  });
  const grant = () => worker.pair({ ...pair, target: 'cloud', revision, access: 'compute' });
  const first = grant();
  const other = grant();
  await harness.setSettings({ agentKey: first.secret });
  const initial = input.requestId;
  const args = (id: string) => ['submit', '--request-id', id, '--revision', revision, '--prompt', 'work'];
  expect((await cli(...args(initial))).ok).toBe(true);
  await worker.tick();
  await worker.tick();
  const next = randomUUID();
  const continuation = [...args(next), '--continue-from', initial];
  expect((await cli(...continuation, '--fork-from', initial)).error.code).toBe('INVALID_ARGUMENT');
  expect((await cli(...args(next), '--fork-from', initial)).error.code).toBe('UNAVAILABLE');
  expect((await cli(...continuation, '--machine', randomUUID())).error.code).toBe('INVALID_ARGUMENT');
  expect((await cli(...continuation, '--at', '2030-01-01T09:00:00Z')).error.code).toBe('INVALID_ARGUMENT');
  const request = { action: 'continue', allocation: initial, input: { target: 'cloud', revision, requestId: next, prompt: 'work' } };
  expect((await call(other.secret, 'device/command', request)).status).toBe(409);
  expect((await cli(...continuation)).ok).toBe(true);
  await worker.tick();
  await worker.tick();
  expect((await cli(...continuation)).id).toBe(next);
  expect((await cli(...args(randomUUID()), '--continue-from', initial)).error.code).toBe('ADMISSION_REFUSED');
  const last = randomUUID();
  expect((await cli(...args(last), '--continue-from', next)).ok).toBe(true);
  await worker.tick();
  await worker.tick();
  expect((await cli('machines')).machines).toMatchObject([{ id: last, machine: 'paused', checkoutId: initial, continuedFrom: next }]);
  expect((await cli('show', initial)).run.attachedRun).toBe(next);
  expect(Buffer.from((await cli('artifact', initial, 'patch')).base64, 'base64').toString()).toBe(initial);
  expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({ allocationId: initial, checkoutId: initial, requestId: last }));
  expect(create).toHaveBeenCalledTimes(1);
  expect(resume).toHaveBeenCalledTimes(2);
  expect(worker.usage().attempts).toBe(3);
});

it('preserves multiline prompts, scoped receipts and results without granting access to other jobs', async () => {
  const { cli, worker, harness, secret, pair, input, call, operator, provider } = await setup();
  const grant = await (await call(operator, 'pair', { ...pair, access: 'agent' })).json() as { id: string; secret: string };
  const other = worker.pair({ ...pair, access: 'agent' });
  await harness.setSettings({ agentKey: grant.secret });
  const prompt = 'Run the following checks:\n  ' + 'x'.repeat(1000);
  const id = input.requestId;
  const args = ['submit', '--request-id', id, '--prompt', prompt, '--revision'];
  expect((await cli(...args, '0'.repeat(64))).error.code).toBe('STALE_DESTINATION');
  for (let attempt = 0; attempt < 2; attempt++) expect(await cli(...args, input.revision)).toEqual({ ok: true, id, action: 'submit', kind: 'run', target: 'build' });
  expect((await cli('show', id)).run.phase).toBe('queued');
  expect((await cli('machine', 'suspend', id)).error.code).toBe('COMPUTE_REQUIRED');
  expect((await cli('preflight')).reason).toBe('target-busy');
  expect((await cli('result', id)).error.code).toBe('NOT_READY');
  expect((await cli('wait', id, '--timeout', '1')).error.code).toBe('TIMEOUT');
  expect((await call(other.secret, 'device/command', { action: 'stop', id, phase: 'queued' })).status).toBe(403);
  expect((await call(other.secret, 'device/command', { action: 'submit', input: { ...input, prompt } })).status).toBe(409);
  expect((await cli('submit', '--request-id', id, '--prompt', 'different', '--revision', input.revision)).error.code).toBe('ADMISSION_REFUSED');
  const waiting = cli('wait', id, '--timeout', '5');
  await new Promise(resolve => setTimeout(resolve, 50));
  await worker.tick(); await worker.tick();
  expect((await waiting).run.phase).toBe('succeeded');
  expect(provider.submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt }));
  expect((await cli('stop', id)).error.code).toBe('UNAVAILABLE');
  expect((await cli('runs')).runs).toHaveLength(1);
  expect(JSON.stringify(await cli('runs'))).not.toContain('Private');
  expect(await cli('result', id)).toMatchObject({ untrusted: true, result: { state: 'succeeded', summary: 'Private response' } });
  for (const key of [secret, other.secret]) expect((await call(key, `device/result/${id}`)).status).toBe(403);
  await harness.setSettings({ agentKey: other.secret });
  expect((await cli('runs')).runs).toEqual([]);
  expect((await cli('result', id)).error.code).toBe('NOT_FOUND');
  worker.revoke(grant.id);
  expect((await call(grant.secret, `device/result/${id}`)).status).toBe(403);
}, 10000);

it('controls only owned schedules and follows scheduled occurrences using separate IDs', async () => {
  const { cli, worker, harness, input, pair } = await setup();
  const grant = worker.pair({ ...pair, access: 'agent' });
  await harness.setSettings({ agentKey: grant.secret });
  const id = input.requestId;
  const args = ['submit', '--prompt', input.prompt, '--revision', input.revision, '--request-id'];
  expect((await cli(...args, id, '--cron', '0 2 * * *', '--timezone', 'UTC')).kind).toBe('schedule');
  expect((await cli('schedules')).schedules).toHaveLength(1);
  expect((await cli('wait', id)).error.code).toBe('RUN_REQUIRED');
  expect((await cli('pause', id)).ok).toBe(true);
  expect((await cli('pause', id)).error.code).toBe('UNAVAILABLE');
  worker.freeze(true);
  expect((await cli('resume', id)).error.code).toBe('UNAVAILABLE');
  worker.freeze(false);
  expect((await cli('resume', id)).ok).toBe(true);
  const due = (await cli('show', id)).schedule.next;
  await worker.tick(due); await worker.tick(due + 100);
  const occurrence = (await cli('show', id)).runs[0];
  expect(occurrence.id).not.toBe(id);
  expect((await cli('result', occurrence.id)).result.state).toBe('succeeded');
  expect((await cli(...args, randomUUID(), '--at', new Date(due + 60000).toISOString())).kind).toBe('schedule');
  await harness.setSettings({ agentKey: worker.pair({ ...pair, access: 'agent' }).secret });
  expect((await cli('schedules')).schedules).toEqual([]);
  expect((await cli('pause', id)).error.code).toBe('NOT_FOUND');
});

it('never resubmits after a lost acknowledgement and ignores wrong receipts', async () => {
  const { cli, harness, worker, input, pair } = await setup();
  const grant = worker.pair({ ...pair, access: 'agent' });
  await harness.setSettings({ agentKey: grant.secret });
  const real = globalThis.fetch;
  const send = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const reply = await real(url, init);
    if (init?.method !== 'POST') return reply;
    await reply.body?.cancel();
    return Response.json({ id: randomUUID() });
  });
  const args = ['submit', '--prompt', input.prompt, '--request-id', input.requestId, '--revision', input.revision];
  const error = await cli(...args);
  expect(error).toMatchObject({ ok: false, id: input.requestId, error: { code: 'UNCONFIRMED' } });
  for (const sensitive of [input.prompt, grant.secret]) expect(JSON.stringify(error)).not.toContain(sensitive);
  expect(send.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);
  send.mockRestore();
  expect((await cli(...args)).id).toBe(input.requestId);
  expect(worker.status().runs).toHaveLength(1);
  expect((await cli('stop', input.requestId)).ok).toBe(true);
  expect((await cli('result', input.requestId)).result).toBeNull();
});

it.skipIf(process.platform === 'win32')('runs the same CLI without a desktop using only a private client file', async () => {
  const { worker, pair, port } = await setup();
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'remote-client-')));
  const file = join(root, 'client.json');
  const grant = worker.pair({ ...pair, access: 'agent' });
  try {
    writeFileSync(file, JSON.stringify({ project: 'app', port, secret: grant.secret }), { mode: 0o600 });
    const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', 'services/remote-compute/agent.ts', 'status', '--json'], {
      env: { HOME: root, PATH: process.env.PATH, ZANA_REMOTE_CLIENT: file }, timeout: 15000
    });
    expect(result.stdout).not.toContain(grant.secret);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, device: grant.id });
    expect((await standalone(['status'], file)).exitCode).toBe(0);
    writeFileSync(file, JSON.stringify({ project: 'app', port, grants: [{ target: 'build', secret: grant.secret }] }));
    expect(JSON.parse((await standalone(['targets', '--json'], file)).stdout).targets[0].target.id).toBe('build');
    expect((await standalone(['status', '--target', 'build'], file)).exitCode).toBe(0);
    expect((await standalone(['status'], file, AbortSignal.abort())).stdout).toContain('CANCELLED');
    chmodSync(file, 0o644);
    expect((await standalone(['status'], file)).exitCode).toBe(1);
    expect((await standalone(['status'], undefined)).exitCode).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 20000);

it('keeps operator controls private, filters history by destination and rejects expired or revoked keys', async () => {
  const { call, worker, input, other, pair, secret, operator, id, rpc, zcc } = await setup('monitor');
  worker.accept({ ...input, requestId: randomUUID(), target: 'other', revision: other });
  worker.accept(input);
  worker.accept({ ...input, requestId: randomUUID(), timing: { cron: '0 2 * * *', timezone: 'UTC' } });
  await worker.tick(); await worker.tick();
  const data = await rpc('status') as Snapshot;
  expect(data.runs.map(row => row.id)).toEqual([input.requestId]);
  expect(data.schedules).toHaveLength(1);
  for (const value of ['Private', 'other', secret, operator]) expect(JSON.stringify(data)).not.toContain(value);
  expect(JSON.stringify(worker.devices())).not.toContain(secret);
  expect((await call(operator, 'device/status')).status).toBe(401);
  expect((await call(secret, 'status')).status).toBe(401);
  expect((await call(secret, 'device/command', { action: 'submit', input })).status).toBe(403);
  expect((await call(secret, 'device/command')).status).toBe(404);
  expect((await call(operator, 'pair', { ...pair, hours: 721 })).status).toBe(409);
  await expect(rpc('review', { action: 'submit', input })).rejects.toThrow();
  zcc.sdk.projects.list = async () => [];
  await expect(rpc('status')).rejects.toThrow();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3600001);
  expect(() => worker.device(secret)).toThrow();
  clock.mockRestore();
  expect((await call(operator, 'revoke', { id })).status).toBe(200);
  expect((await call(secret, 'device/status')).status).toBe(403);
  await expect(rpc('status')).rejects.toThrow();
});

it('binds native approval to each exact submission and refuses replay, stale state and cross-target actions', async () => {
  const { call, worker, input, other, rpc, approve, execute, secret, harness } = await setup();
  const request = { action: 'submit', input };
  const token = await approve(request);
  await expect(rpc('execute', { token, request: { ...request, input: { ...input, prompt: 'changed' } } })).rejects.toThrow();
  expect(worker.status().runs).toHaveLength(0);
  expect(await rpc('execute', { token, request })).toEqual({ id: input.requestId });
  await expect(rpc('execute', { token, request })).rejects.toThrow();
  await execute(request);
  expect(worker.status().runs).toHaveLength(1);
  const foreign = { ...input, target: 'other', requestId: randomUUID(), revision: other };
  expect((await call(secret, 'device/command', { action: 'submit', input: foreign })).status).toBe(403);
  worker.accept(foreign);
  const stop = { action: 'stop', id: input.requestId, phase: 'queued' };
  expect((await call(secret, 'device/command', { ...stop, id: foreign.requestId })).status).toBe(403);
  await execute(stop);
  expect((await call(secret, 'device/command', stop)).status).toBe(403);
  await expect(approve(stop)).rejects.toThrow();
  const timing = { cron: '0 1 * * *', timezone: 'Europe/Zurich' };
  const schedule = { ...input, requestId: randomUUID(), timing };
  await execute({ action: 'submit', input: schedule });
  const pause = { action: 'pause', id: schedule.requestId, next: worker.status().schedules[0].next };
  await execute(pause);
  expect((await call(secret, 'device/command', pause)).status).toBe(403);
  worker.freeze(true);
  await expect(approve({ ...pause, action: 'resume' })).rejects.toThrow();
  await expect(approve(request)).rejects.toThrow();
  worker.freeze(false);
  await execute({ ...pause, action: 'resume' });
  expect(worker.status().schedules[0].paused).toBe(false);
  await worker.tick(worker.status().schedules[0].next!);
  const occurrence = worker.status().runs.find(row => row.schedule === schedule.requestId)!;
  expect(() => worker.accept({ ...foreign, requestId: occurrence.id })).toThrow('Admission refused');
  const status = await rpc('status') as Snapshot;
  expect(() => review(status, { action: 'submit', input: { ...input, timing: { at: new Date(0).toISOString() } } })).toThrow();
  expect(review(status, { action: 'submit', input: { ...input, timing: { at: new Date(Date.now() + 60000).toISOString() } } }).binding.targetLabel).toContain('Once');
  await harness.setSettings({ deviceKey: 'not a device' });
  await expect(rpc('status')).rejects.toThrow();
});

it('baselines the device, delivers only new metadata and never duplicates an outcome', async () => {
  const { harness, push, worker, input } = await setup();
  await harness.setSettings({ inbox: true });
  await vi.waitFor(() => expect(harness.kv.has('inbox')).toBe(true));
  worker.accept(input);
  await worker.tick(); await worker.tick();
  const sync = async () => {
    await harness.setSettings({ inbox: false });
    await new Promise(resolve => setImmediate(resolve));
    await harness.setSettings({ inbox: true });
  };
  await sync();
  await vi.waitFor(() => expect(push).toHaveBeenCalledTimes(1));
  expect(push).toHaveBeenCalledWith({ projectId: 'app', comments: expect.stringContaining(input.requestId) });
  expect(JSON.stringify(push.mock.calls)).not.toContain('Private');
  await sync();
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(push).toHaveBeenCalledTimes(1);
});
