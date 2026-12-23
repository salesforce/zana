import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { upsertHost } from '@zana-ai/zcc-db';
import { startProductServer, type ProductServer } from './product-server.js';

let server: ProductServer;
let dir: string;
const row = { id: 's', projectId: 'p', hostId: 'primary', profile: 'shell', status: 'running' };
async function boot(projectHostId?: string, remote?: { host: string }) {
  dir = mkdtempSync(join(tmpdir(), 'zcc-cli-api-'));
  writeFileSync(join(dir, 'projects.json'), JSON.stringify({ version: 1, projects: [
    { id: 'p', name: 'Project', path: dir, hostId: projectHostId, remote, createdAt: 1, lastActiveAt: 1 }
  ] }));
  server = await startProductServer({ dataDir: dir, origins: { serverPort: 0, devAppPort: 5173 } });
  upsertHost(server.ctx.db, { id: 'primary', name: 'Primary', hostKeyHash: 'a'.repeat(64), isPrimary: true });
  const ops = {
    create: vi.fn(async (): Promise<unknown> => ({ ok: true, value: row })),
    status: vi.fn(async (): Promise<unknown> => ({ ok: true, value: { state: 'idle' } })),
    list: vi.fn(async (): Promise<unknown> => ({ ok: true, value: [row] })),
    get: vi.fn(async (): Promise<unknown> => ({ ok: true, value: row })),
    reply: vi.fn(async (): Promise<unknown> => ({ ok: true, value: true })),
    close: vi.fn(async (): Promise<unknown> => ({ ok: true, value: true }))
  };
  server.ctx.cliAgentOps = ops;
  return ops;
}
async function request(path = '', method = 'GET', body?: unknown) {
  const response = await fetch(`${server.url}api/v1/cli-agents${path}`, {
    method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  });
  return { status: response.status, body: await response.json() };
}
afterEach(async () => { await server?.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });

it('returns unavailability without a desktop bridge', async () => {
  await boot(); server.ctx.cliAgentOps = undefined;
  expect((await request()).status).toBe(502);
});

it('validates the project and machine before forwarding any executable intent', async () => {
  const ops = await boot();
  for (const body of [{}, { projectId: 'p', profile: 'bad' }, { projectId: 12, profile: 'shell' }])
    expect((await request('', 'POST', body)).status).toBe(400);
  expect((await request('', 'POST', { projectId: 'missing', profile: 'shell' })).status).toBe(404);
  for (const hostId of ['secondary', '', 0, null])
    expect((await request('', 'POST', { projectId: 'p', profile: 'shell', hostId })).status).toBe(409);
  expect(ops.create).not.toHaveBeenCalled();
});

it('rejects a foreign project owner even when the caller selects the primary', async () => {
  const ops = await boot('secondary');
  expect((await request('', 'POST', { projectId: 'p', hostId: 'primary', profile: 'shell' })).status).toBe(409);
  expect(ops.create).not.toHaveBeenCalled();
});

it.each([undefined, 'secondary'])('forwards registered SSH CLI launches with daemon binding %s', async hostId => {
  const ops = await boot(hostId, { host: 'ssh-box' });
  for (const requested of [undefined, 'primary', ...(hostId ? [hostId] : [])]) {
    expect((await request('', 'POST', { projectId: 'p', profile: 'shell', hostId: requested })).status).toBe(201);
    expect(ops.create).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: 'p', hostId: requested }));
  }
  ops.create.mockClear();
  for (const requested of ['other', '', null, 42]) {
    expect((await request('', 'POST', { projectId: 'p', profile: 'shell', hostId: requested })).status).toBe(409);
  }
  expect(ops.create).not.toHaveBeenCalled();
});

it('forwards the primary selection and validates optional launch fields', async () => {
  const ops = await boot('primary');
  const fields = { projectId: 'p', hostId: 'primary', profile: 'shell', prompt: 'task', personaId: 'persona',
    extraArgs: ['safe', 1], harnessRouting: {}, worktree: { branch: 'feature' }, environment: 'local',
    isolateScratch: 'scratch', title: 'title', cols: 110, rows: 42 };
  const result = await request('', 'POST', fields);
  expect(result).toMatchObject({ status: 201, body: { agent: { hostId: 'primary', status: 'idle' } } });
  expect(ops.create).toHaveBeenCalledWith({ ...fields, extraArgs: ['safe'] });
  for (const worktree of [true, false, 'invalid']) {
    ops.status.mockResolvedValueOnce({ ok: false, code: 'NOT_FOUND', message: 'gone' });
    expect((await request('', 'POST', { projectId: 'p', profile: 'shell', worktree, isolateScratch: true })).body.agent.status).toBe('running');
  }
});

it.each([
  ['NOT_FOUND', 404], ['unknown-session', 404], ['CANCELLED', 403], ['FORBIDDEN_AGENT', 403],
  ['DISPATCH_REJECTED', 409], ['DISPATCH_WAITING', 409], ['host_disconnected', 502], ['UNAVAILABLE', 502], ['BAD_ARGS', 400], ['INVALID', 400], ['DENIED', 400]
])('preserves %s authorization failures across create, list, get, and stop', async (code, httpStatus) => {
  const ops = await boot();
  const failure = { ok: false, code, message: 'denied' };
  for (const method of ['create', 'list', 'get', 'close'] as const) ops[method].mockResolvedValue(failure);
  expect((await request('', 'POST', { projectId: 'p', profile: 'shell' })).status).toBe(httpStatus);
  expect((await request()).status).toBe(httpStatus);
  expect((await request('/s')).status).toBe(httpStatus);
  expect((await request('/s/stop', 'POST', {})).status).toBe(httpStatus);
});

it('handles list envelopes and filters tags before status requests', async () => {
  const ops = await boot();
  ops.list.mockResolvedValue({ ok: true, value: { value: [row, { ...row, id: 'tagged', title: 'keep' }] } });
  ops.status.mockResolvedValue({ ok: true, value: { status: 'working' } });
  expect((await request('?tag=keep')).body.agents).toEqual([expect.objectContaining({ id: 'tagged', hostId: 'primary', status: 'working' })]);
  expect(ops.status).toHaveBeenCalledExactlyOnceWith('tagged');
  ops.list.mockResolvedValue({ ok: true, value: {} });
  expect((await request()).body.agents).toEqual([]);
  ops.list.mockResolvedValue({ ok: true, value: [row] });
  ops.status.mockResolvedValue({ ok: false, code: 'NOT_FOUND', message: 'gone' });
  expect((await request()).body.agents[0].status).toBe('running');
});

it('validates single-session responses without inventing an execution owner', async () => {
  const ops = await boot();
  for (const value of [null, {}, { value: { id: 'missing-project' } }]) {
    ops.get.mockResolvedValueOnce({ ok: true, value });
    expect((await request('/s')).status).toBe(404);
  }
  ops.get.mockResolvedValue({ ok: true, value: { value: row } });
  ops.status.mockResolvedValueOnce({ ok: true, value: { value: { state: 'done' } } });
  expect((await request('/s')).body.agent).toMatchObject({ hostId: 'primary', status: 'done' });
  ops.status.mockResolvedValueOnce({ ok: true, value: null });
  expect((await request('/s')).body.agent.status).toBe('unknown');
});

it('validates replies and rejects unsupported route shapes', async () => {
  const ops = await boot();
  for (const text of ['', 1, null]) expect((await request('/s/reply', 'POST', { text })).status).toBe(400);
  expect(ops.reply).not.toHaveBeenCalled();
  expect((await request('/s/reply', 'POST', { text: 'hello' })).status).toBe(200);
  expect(ops.reply).toHaveBeenCalledWith('s', 'hello');
  expect((await request('/s/unknown', 'POST', {})).status).toBe(404);
  expect((await request('/s/stop', 'GET')).status).toBe(404);
});

it('relays the retention preview policy to main and maps outcomes', async () => {
  const ops = await boot();
  const preview = vi.fn(async (_policy: unknown): Promise<number> => 2);
  server.ctx.cliAgentOps = { ...ops, previewCliFinishedRetention: preview };
  const post = async (body: unknown) => {
    const response = await fetch(`${server.url}api/v1/config/cli-finished-retention/preview`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
    });
    return { status: response.status, body: await response.json() };
  };
  expect(await post({ policy: { maxPerProject: 1 } })).toEqual({ status: 200, body: { count: 2 } });
  expect(preview).toHaveBeenCalledWith({ maxPerProject: 1 });
  expect(await post({})).toEqual({ status: 200, body: { count: 2 } });
  expect(preview).toHaveBeenLastCalledWith(undefined);
  preview.mockRejectedValueOnce(new Error('boom'));
  expect((await post({ policy: {} })).status).toBe(502);
  server.ctx.cliAgentOps = ops;
  expect((await post({ policy: {} })).status).toBe(503);
});

const UUID = '3f2b8c1e-5a4d-4e6f-9b0a-1c2d3e4f5a6b';

it('forwards a valid resumeSessionId to main and keeps it out of fresh launches', async () => {
  const ops = await boot('primary');
  expect((await request('', 'POST', { projectId: 'p', profile: 'codex', resumeSessionId: UUID })).status).toBe(201);
  expect(ops.create).toHaveBeenLastCalledWith(expect.objectContaining({ profile: 'codex', resumeSessionId: UUID }));
  await request('', 'POST', { projectId: 'p', profile: 'codex' });
  expect(ops.create.mock.calls.at(-1)![0]).not.toHaveProperty('resumeSessionId');
});

it.each([
  ['-x'], ['--resume'], ['a b'], ['last'], ['LATEST'], [''], ['x'.repeat(129)], [42], [null], [['a']]
])('rejects resumeSessionId %j with a friendly 400 before main is called', async (resumeSessionId) => {
  const ops = await boot();
  const result = await request('', 'POST', { projectId: 'p', profile: 'codex', resumeSessionId });
  expect(result).toMatchObject({ status: 400, body: { ok: false, code: 'invalid-input' } });
  expect(result.body.message).toMatch(/resumeSessionId/);
  expect(ops.create).not.toHaveBeenCalled();
});

it('rejects resume for a remote project (SSH) with 400', async () => {
  const ops = await boot(undefined, { host: 'box' });
  const result = await request('', 'POST', { projectId: 'p', profile: 'codex', resumeSessionId: UUID });
  expect(result).toMatchObject({ status: 400, body: { code: 'invalid-input' } });
  expect(result.body.message).toMatch(/remote/);
  expect(ops.create).not.toHaveBeenCalled();
});

it('rejects resume on a remote machine with 400, not the generic 409', async () => {
  const ops = await boot();
  const result = await request('', 'POST', { projectId: 'p', profile: 'codex', hostId: 'secondary', resumeSessionId: UUID });
  expect(result).toMatchObject({ status: 400 });
  expect(result.body.message).toMatch(/remote/);
  expect(ops.create).not.toHaveBeenCalled();
});

it('rejects resume for a project owned by another machine with 400', async () => {
  const ops = await boot('secondary');
  expect((await request('', 'POST', { projectId: 'p', profile: 'codex', resumeSessionId: UUID })).status).toBe(400);
  expect(ops.create).not.toHaveBeenCalled();
});

it('maps main refusals of a resume id to 400 and 403', async () => {
  const ops = await boot();
  ops.create.mockResolvedValue({ ok: false, code: 'RESUME_FORBIDDEN', message: 'session does not belong to this project' });
  expect(await request('', 'POST', { projectId: 'p', profile: 'codex', resumeSessionId: UUID }))
    .toMatchObject({ status: 403, body: { code: 'RESUME_FORBIDDEN', message: 'session does not belong to this project' } });
  ops.create.mockResolvedValue({ ok: false, code: 'BAD_ARGS', message: 'profile does not support resume' });
  expect((await request('', 'POST', { projectId: 'p', profile: 'shell', resumeSessionId: UUID })).status).toBe(400);
});

it('returns provider session fields and marks remote sessions stateSource unavailable', async () => {
  const ops = await boot();
  const detail = { ...row, hostId: undefined, profile: 'codex', createdAt: 99, codexSessionId: 'c1', extraArgs: ['-m', 'gpt-5'] };
  ops.get.mockResolvedValue({ ok: true, value: detail });
  const local = (await request('/s')).body.agent;
  expect(local).toMatchObject({ providerSessionId: 'c1', providerSessionIdKind: 'codex', providerSessionIdState: 'detected', launchModel: 'gpt-5', createdAt: 99 });
  // No status edge yet: tracked, state unknown. A cached edge shows through.
  expect(local).toMatchObject({ stateSource: 'tracked', state: 'unknown' });
  server.ctx.cliAgentState.applyStatus('s', 'working', 5);
  expect((await request('/s')).body.agent).toMatchObject({ stateSource: 'tracked', state: 'working' });
  ops.list.mockResolvedValue({ ok: true, value: [{ ...detail, hostId: 'secondary' }] });
  expect((await request()).body.agents[0]).toMatchObject({ stateSource: 'unavailable' });
  ops.create.mockResolvedValue({ ok: true, value: { ...detail, exitCode: 1, status: 'exited' } });
  expect((await request('', 'POST', { projectId: 'p', profile: 'codex' })).body.agent).toMatchObject({ exitCode: 1, providerSessionIdState: 'detected' });
});

it('marks sessions of an SSH project stateSource unavailable', async () => {
  const ops = await boot(undefined, { host: 'box' });
  ops.get.mockResolvedValue({ ok: true, value: { ...row, hostId: undefined, profile: 'claude' } });
  expect((await request('/s')).body.agent).toMatchObject({ stateSource: 'unavailable' });
});

it('omits state for an exited session and keeps the live status string for wait()', async () => {
  const ops = await boot();
  ops.get.mockResolvedValue({ ok: true, value: { ...row, status: 'exited' } });
  const agent = (await request('/s')).body.agent;
  expect(agent).toMatchObject({ status: 'exited', stateSource: 'tracked' });
  expect(agent).not.toHaveProperty('state');
  ops.get.mockResolvedValue({ ok: true, value: row });
  expect((await request('/s')).body.agent.status).toBe('idle');
});
