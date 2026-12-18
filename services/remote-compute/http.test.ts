import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import { Targets } from './contracts.js';
import { consoleServer } from './http.js';
import { RemoteWorker } from './worker.js';
import { slack } from './adapters/notifications.js';
import { summarize } from './adapters/planner.js';

it('enforces the private console boundary and separates proposals from approvals', async () => {
  const targets = new Targets();
  const submit = vi.fn(async () => 'task');
  const revision = targets.add({ id: 'app', project: 'test', settings: {}, account: 'one', provider: 'test' }, {
    identity: 'mock', description: 'test', submit, observe: async () => ({ state: 'running' })
  });
  const worker = new RemoteWorker(':memory:', targets);
  const key = randomBytes(32).toString('hex');
  const proposal = { target: 'app', prompt: 'private instructions' };
  const server = consoleServer(worker, key, { propose: async objective => [{ ...proposal, target: objective }] });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (path: string, body?: unknown, headers?: Record<string, string>) => fetch(url + path, {
    method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body)
  });
  try {
    expect((await call('/')).headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect((await call('/console.js')).status).toBe(200);
    expect((await fetch(url + '/status')).status).toBe(401);
    expect((await call('/status', undefined, { origin: 'https://example.org' })).status).toBe(403);
    expect((await call('/status')).status).toBe(200);
    expect((await call('/plan', { objective: 'wrong' })).status).toBe(409);
    expect(await (await call('/plan', { objective: 'app' })).json()).toEqual({ drafts: [proposal] });
    expect(worker.status().runs).toHaveLength(0);
    const input = { ...proposal, revision, requestId: randomUUID() };
    expect((await call('/submit', { ...input, provider: 'other' })).status).toBe(409);
    expect((await call('/submit', input)).status).toBe(200);
    expect((await call('/submit', input)).status).toBe(200);
    expect((await call('/act', { action: 'release', id: input.requestId })).status).toBe(409);
    expect((await call('/act', { action: 'stop', id: input.requestId })).status).toBe(200);
    const scheduled = { ...input, requestId: randomUUID(), timing: { cron: '0 2 * * *', timezone: 'UTC' } };
    expect((await call('/submit', scheduled)).status).toBe(200);
    const change = { id: scheduled.requestId, action: 'update', requestId: randomUUID(), revision, prompt: 'new task' };
    expect((await call('/schedule', { ...change, target: 'other' })).status).toBe(409);
    expect(await (await call('/schedule', change)).json()).toEqual({ id: change.id, requestId: change.requestId });
    const manual = { id: change.id, action: 'run-now', requestId: randomUUID(), revision };
    expect(await (await call('/schedule', manual)).json()).toMatchObject({ runId: manual.requestId });
    expect((await call('/schedule', { id: scheduled.requestId, action: 'pause' })).status).toBe(200);
    expect(worker.status().runs.find(run => run.id === manual.requestId)?.phase).toBe('cancelled');
    expect((await call('/schedule', { id: scheduled.requestId, action: 'remove' })).status).toBe(200);
    expect((await call('/control', { frozen: true })).status).toBe(200);
    expect((await call('/submit', { ...input, requestId: randomUUID() })).status).toBe(409);
    expect((await call('/artifact', { id: input.requestId, kind: '../../' })).status).toBe(409);
    expect((await call('/unknown', {})).status).toBe(404);
    expect(submit).not.toHaveBeenCalled();
  } finally { server.close(); worker.close(); }
});

it('matches selected reports against durable results and sends metadata-only notices once', async () => {
  const targets = new Targets();
  const revision = targets.add({ id: 'app', project: 'test', settings: {}, account: 'one', provider: 'test' }, {
    identity: 'mock', description: 'test', submit: async () => 'task', observe: async () => ({ state: 'succeeded', summary: 'private output' })
  });
  const delivery = vi.fn(async (_url: string | URL | Request, _options?: RequestInit) => new Response('ok'));
  const model = vi.fn(async (_url: string | URL | Request, _options?: RequestInit) => Response.json({ content: [{ type: 'text', text: 'Comparison' }] }));
  expect(() => slack('https://example.org')).toThrow();
  const worker = new RemoteWorker(':memory:', targets, 1, 5, slack('https://hooks.slack.com/services/mock/demo/example', delivery));
  const key = randomBytes(32).toString('hex');
  const server = consoleServer(worker, key, undefined, summarize('fixture', 'demo', model));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/summarize`;
  const id = randomUUID();
  const compare = (summary: string) => fetch(url, { method: 'POST', headers: {
    authorization: `Bearer ${key}`, 'content-type': 'application/json'
  }, body: JSON.stringify({ reports: [{ id, summary }] }) });
  try {
    worker.accept({ requestId: id, revision, target: 'app', prompt: 'private input', notify: true });
    await worker.tick();
    await worker.tick();
    await worker.tick();
    expect(delivery).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(delivery.mock.calls[0][1]?.body))).toEqual({ text: `Zana remote work ${id}: succeeded. Open your private console for details.` });
    expect(worker.status().runs[0].notification).toBe('sent');
    expect((await compare('tampered')).status).toBe(409);
    expect(model).not.toHaveBeenCalled();
    expect(await (await compare('private output')).json()).toEqual({ summary: 'Comparison' });
    expect(String(model.mock.calls[0][1]?.body)).not.toContain('private input');
    delivery.mockResolvedValueOnce(new Response('unavailable', { status: 503 }));
    worker.accept({ requestId: randomUUID(), revision, target: 'app', prompt: 'another', notify: true });
    await worker.tick();
    await worker.tick();
    await worker.tick();
    expect(delivery).toHaveBeenCalledTimes(2);
    expect(worker.status().runs[0].notification).toBe('unconfirmed');
  } finally { server.close(); worker.close(); }
});
