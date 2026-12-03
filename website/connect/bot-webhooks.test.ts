import { createHash, createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BOT_WEBHOOK_PATH, createBotWebhooks } from './bot-webhooks.mjs';
import { openConnectDatabase } from './database.mjs';
import { ConnectError, createRegistry } from './registry.mjs';
import { createHostedConnect } from './runtime.mjs';

const origin = 'https://example.com';
const domain = 'connect.example.com';
const sessionSecret = 'bot-webhook-test-session-secret';
const relayKey = 'k'.repeat(43);
const validId = 'a777fa0a-41f2-4fab-b8cc-d62af8a9eb39';
const managePath = `${BOT_WEBHOOK_PATH}/manage`;
const deliveryPath = `${BOT_WEBHOOK_PATH}/${validId}`;
let db: Awaited<ReturnType<typeof openConnectDatabase>>;
let registry: ReturnType<typeof createRegistry>;
let service: ReturnType<typeof createBotWebhooks>;
let now: number;
type RelayInput = { accountId: string; serverId: string; pluginId: string; payload: { body: string; signature: string } };
type RelayResult = { status: number; body: { status?: string; threadId?: string; error?: string } };
const dispatchPlugin = vi.fn<(input: RelayInput) => Promise<RelayResult>>(async ({ payload }) => ({
  status: 200,
  body: { status: JSON.parse(payload.body).test ? 'test' : 'accepted', threadId: 'private-thread' }
}));

async function enroll(target: typeof registry, owner = 'alice') {
  const start = await target.startEnrollment('Laptop');
  await target.approveEnrollment(owner, start.userCode);
  return target.pollEnrollment(start.deviceCode);
}

beforeEach(async () => {
  now = 1_800_000_000_000;
  dispatchPlugin.mockClear();
  db = await openConnectDatabase(':memory:', { production: false });
  await db.migrate();
  registry = createRegistry(db, { domain, accountUrl: origin, now: () => now });
  service = createBotWebhooks({ db, registry, sessionSecret, dispatchPlugin, pluginId: 'bots', now: () => now, queueIntervalMs: 0 });
});
afterEach(async () => {
  await service?.close();
  await db?.close();
});

function post(path: string, value: string, credential?: string, headers: Record<string, string> = {}) {
  return service.dispatch(new Request(origin + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(credential ? { authorization: `Bearer ${credential}` } : {}), ...headers },
    body: value
  }), 'test-client');
}
const action = (name: string, credential?: string, data: object = {}) =>
  post(managePath, JSON.stringify({ pluginId: 'bots', id: validId, action: name, ...data }), credential);

async function setup() {
  const desktop = await enroll(registry);
  const registered = await action('create', desktop.credential, { relayKey });
  expect(registered.status).toBe(201);
  return { desktop, ...await registered.json() as { url: string; secret: string } };
}

it('scopes management to the enrolled desktop and rotates a stable URL', async () => {
  const { desktop, url, secret } = await setup();
  const sibling = await enroll(registry);
  const outsider = await enroll(registry, 'bob');
  expect(url).toBe(origin + deliveryPath);
  expect(secret).toMatch(/^[\w-]{43}$/);
  expect((await action('create', desktop.credential, { relayKey })).status).toBe(200);
  expect(await (await action('create', desktop.credential, { relayKey })).json()).toEqual({ url, secret });
  expect((await action('create', desktop.credential, { relayKey: 'p'.repeat(43) })).status).toBe(409);
  expect((await action('create', desktop.credential, { relayKey, pluginId: 'another' })).status).toBe(400);
  expect((await action('create', desktop.credential, { relayKey: 'bad' })).status).toBe(400);
  expect((await action('rotate', secret)).status).toBe(401);
  expect((await action('rotate', outsider.credential)).status).toBe(404);
  expect((await action('test', sibling.credential)).status).toBe(404);
  expect((await action('create', outsider.credential, { relayKey })).status).toBe(409);
  expect((await action('delete', sibling.credential)).status).toBe(200);

  const rotated = await (await action('rotate', desktop.credential)).json() as { url: string; secret: string };
  expect(rotated.url).toBe(url);
  expect(rotated.secret).not.toBe(secret);
  expect((await post(deliveryPath, '{}', secret)).status).toBe(401);
  expect((await post(deliveryPath, '{}', rotated.secret)).status).toBe(202);
  expect(JSON.stringify(await db.query('SELECT * FROM connect_bot_webhooks'))).not.toContain(rotated.secret);
  expect((await action('delete', desktop.credential)).status).toBe(200);
  expect((await action('delete', desktop.credential)).status).toBe(200);
  expect((await post(deliveryPath, '{}', rotated.secret)).status).toBe(404);
  await service.drain();
  expect(dispatchPlugin).not.toHaveBeenCalled();
});

it('authenticates deliveries, preserves idempotency keys and strips private dispatch details', async () => {
  const { desktop, secret } = await setup();
  const payload = { repository: 'demo', action: 'deployed' };
  const raw = JSON.stringify(payload);
  const response = await post(deliveryPath, raw, secret, { 'idempotency-key': 'delivery-1' });
  expect(response.status).toBe(202);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({ status: 'queued', deliveryId: 'delivery-1' });
  expect(dispatchPlugin).not.toHaveBeenCalled();
  await service.drain();
  const dispatch = dispatchPlugin.mock.calls[0][0];
  expect(dispatch).toMatchObject({ accountId: 'alice', serverId: desktop.serverId, pluginId: 'bots' });
  expect(JSON.parse(dispatch.payload.body)).toEqual({ id: validId, deliveryId: 'delivery-1', payload, test: false, issuedAt: now });
  expect(dispatch.payload.signature).toBe(createHmac('sha256', relayKey).update(dispatch.payload.body).digest('hex'));

  expect(await (await post(deliveryPath, raw, secret, { 'idempotency-key': 'delivery-1' })).json())
    .toEqual({ status: 'duplicate', deliveryId: 'delivery-1' });
  expect(await (await post(deliveryPath, raw, secret)).json()).toEqual({
    status: 'queued', deliveryId: createHash('sha256').update(raw).digest('hex')
  });
  await service.drain();
  expect((await post(deliveryPath, raw)).status).toBe(401);
  expect(dispatchPlugin).toHaveBeenCalledTimes(2);
});

it('verifies GitHub signatures on exact bytes and deduplicates independently of unsigned headers', async () => {
  const { secret } = await setup();
  const raw = '{  "event": "deployed" }\n';
  const signature = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
  const headers = { 'x-hub-signature-256': signature, 'x-github-delivery': 'github-id' };
  const deliveryId = createHash('sha256').update(raw).digest('hex');
  expect(await (await post(deliveryPath, raw, undefined, headers)).json()).toEqual({ status: 'queued', deliveryId });
  const changed = { ...headers, 'x-github-delivery': 'another-id', 'idempotency-key': 'another-key' };
  expect(await (await post(deliveryPath, raw, undefined, changed)).json()).toEqual({ status: 'duplicate', deliveryId });
  await service.drain();
  expect(dispatchPlugin.mock.calls.map(([input]) => JSON.parse(input.payload.body).deliveryId)).toEqual([deliveryId]);
  expect((await post(deliveryPath, raw.trim(), undefined, headers)).status).toBe(401);
  expect((await post(deliveryPath, raw, secret, { ...headers, 'x-hub-signature-256': 'incorrect' })).status).toBe(401);
  expect(dispatchPlugin).toHaveBeenCalledOnce();
});

it('bounds and validates request input before dispatch', async () => {
  const { secret } = await setup();
  expect((await post(deliveryPath, '{}', secret, { origin: 'https://other.example' })).status).toBe(403);
  expect((await service.dispatch(new Request(origin + deliveryPath), 'test-client')).status).toBe(405);
  expect((await post(deliveryPath, '{}', secret, { 'content-type': 'text/plain' })).status).toBe(415);
  expect((await post(deliveryPath, '{}', secret, { 'content-length': String(20_000) })).status).toBe(413);
  expect((await post(deliveryPath, JSON.stringify({ field: 'x'.repeat(17000) }), secret)).status).toBe(413);
  for (const raw of ['[]', 'true', '{"', 'null']) expect((await post(deliveryPath, raw, secret)).status).toBe(400);
  expect((await post(deliveryPath, '{}', secret, { 'idempotency-key': 'x'.repeat(129) })).status).toBe(400);
  expect((await post(deliveryPath, '{"deep":' + '['.repeat(7000) + '0' + ']'.repeat(7000) + '}', secret)).status).toBe(400);
  expect((await post(`${BOT_WEBHOOK_PATH}/invalid-id`, '{}', secret)).status).toBe(404);
  expect(dispatchPlugin).not.toHaveBeenCalled();
});

it('runs a distinct no-agent test only for the owning desktop and reports relay outcomes without repeating dispatch', async () => {
  const { desktop, secret } = await setup();
  const fakeTest = await post(deliveryPath, '{"test":true}', secret);
  expect(await fakeTest.json()).toMatchObject({ status: 'queued' });
  await service.drain();
  const test = await action('test', desktop.credential);
  expect(test.status).toBe(200);
  expect(await test.json()).toMatchObject({ status: 'test', deliveryId: expect.any(String) });
  expect(JSON.parse(dispatchPlugin.mock.calls[1][0].payload.body)).toMatchObject({ test: true, payload: {} });

  for (const [status, error] of [[409, 'webhook_busy'], [503, 'webhook_offline']] as const) {
    dispatchPlugin.mockResolvedValueOnce({ status, body: { error } });
    const result = await action('test', desktop.credential);
    expect(result.status).toBe(status);
    expect(await result.json()).toEqual({ error });
  }
  dispatchPlugin.mockRejectedValueOnce(new ConnectError('computer_offline', 503));
  expect(await (await action('test', desktop.credential)).json()).toEqual({ error: 'computer_offline' });
  dispatchPlugin.mockRejectedValueOnce(new Error('private diagnostics'));
  expect(await (await action('test', desktop.credential)).json()).toEqual({ error: 'webhook_dispatch_unconfirmed' });
  dispatchPlugin.mockResolvedValueOnce({ status: 500, body: { error: 'internal private data' } });
  expect(await (await action('test', desktop.credential)).json()).toEqual({ error: 'webhook_dispatch_unconfirmed' });
  expect(dispatchPlugin).toHaveBeenCalledTimes(7);
});

it('keeps queued deliveries on pause and exposes counts only to the owning enrollment', async () => {
  const desktop = await enroll(registry);
  const sibling = await enroll(registry);
  const issued = await action('create', desktop.credential, { relayKey, enabled: false });
  const { secret } = await issued.json();
  expect(issued.status).toBe(201);
  expect((await post(deliveryPath, '{}', secret)).status).toBe(409);
  expect((await action('set-enabled', desktop.credential, { enabled: 'yes' })).status).toBe(400);
  expect((await action('status', sibling.credential)).status).toBe(404);
  expect((await action('set-enabled', sibling.credential, { enabled: true })).status).toBe(404);
  expect(await (await action('set-enabled', desktop.credential, { enabled: true })).json()).toEqual({ enabled: true });
  expect((await post(deliveryPath, '{}', secret)).status).toBe(202);
  expect(await (await action('set-enabled', desktop.credential, { enabled: false })).json()).toEqual({ enabled: false });
  await service.drain();
  expect(dispatchPlugin).not.toHaveBeenCalled();
  expect(await (await action('status', desktop.credential)).json()).toEqual({ queued: 1, delivered: 0, failed: 0 });
  expect((await action('set-enabled', desktop.credential, { enabled: true })).status).toBe(200);
  await service.drain();
  expect(dispatchPlugin).toHaveBeenCalledOnce();
  expect(await (await action('status', desktop.credential)).json()).toEqual({ queued: 0, delivered: 1, failed: 0 });
});

it('rate limits authenticated triggers and rejects deliveries after server revocation', async () => {
  const { desktop, secret } = await setup();
  for (let i = 0; i < 30; i++) expect((await post(deliveryPath, '{}', secret)).status).toBe(202);
  expect((await post(deliveryPath, '{}', secret)).status).toBe(429);
  now += 60_000;
  expect((await post(deliveryPath, '{}', secret)).status).toBe(202);
  await registry.revoke('alice', 'server', desktop.serverId);
  expect((await post(deliveryPath, '{}', secret)).status).toBe(404);
  expect((await action('test', desktop.credential)).status).toBe(401);
  await service.drain();
  expect(dispatchPlugin).not.toHaveBeenCalled();
});

it('limits stored webhooks to the enrolled computer capacity without blocking other computers', async () => {
  const desktop = await enroll(registry);
  const another = await enroll(registry);
  await db.query(
    "WITH RECURSIVE slots(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM slots WHERE i<1000) INSERT INTO connect_bot_webhooks(id,server_id,user_id,relay_key,secret_salt) SELECT 'occupied-' || i,$1,'alice',$2,'unused' FROM slots",
    [desktop.serverId, relayKey]
  );
  expect((await action('create', desktop.credential, { relayKey })).status).toBe(429);
  expect((await action('create', another.credential, { relayKey })).status).toBe(201);
});

it('keeps an offline delivery across hosted restart and forwards it over the authenticated relay', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'zana-bot-webhooks-'));
  const database = join(dir, 'connect.sqlite');
  try {
    const seed = await openConnectDatabase(database, { production: false });
    let desktop;
    try {
      await seed.migrate();
      desktop = await enroll(createRegistry(seed, { domain, accountUrl: origin }));
    } finally {
      await seed.close();
    }
    const start = () => createHostedConnect({
      CONNECT_DOMAIN: domain, PUBLIC_BASE_URL: origin, SESSION_SECRET: sessionSecret, NODE_ENV: 'test', DATABASE_URL: database
    }, { relayEnabledForTests: true });
    let runtime = await start();
    if (!runtime) throw new Error('Test runtime did not start');
    const server = createServer((req, res) => void runtime!.handleHttp(req, res));
    server.on('upgrade', (req, socket, head) => void runtime!.handleUpgrade(req, socket, head));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const call = (path: string, body: object, credential: string) => new Promise<{ status: number; body: Record<string, string> }>((resolve, reject) => {
      const operation = request({ host: '127.0.0.1', port, path, method: 'POST', headers: {
        host: 'example.com', 'x-forwarded-proto': 'https', authorization: `Bearer ${credential}`, 'content-type': 'application/json'
      } }, res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(Buffer.concat(chunks).toString()) }));
      });
      operation.on('error', reject);
      operation.end(JSON.stringify(body));
    });
    let socket: WebSocket | undefined;
    try {
      expect(runtime.matches({ headers: { host: 'example.com' }, url: deliveryPath })).toBe(true);
      const issued = await call(managePath, { pluginId: 'bots', action: 'create', relayKey, id: validId }, desktop.credential);
      expect(issued.status).toBe(201);
      const offline = await call(deliveryPath, { event: 'deployed' }, issued.body.secret);
      expect(offline).toMatchObject({ status: 202, body: { status: 'queued' } });
      await runtime.close();
      runtime = await start();
      if (!runtime) throw new Error('Test runtime did not restart');
      expect(await call(deliveryPath, { event: 'deployed' }, issued.body.secret))
        .toEqual({ status: 202, body: { status: 'duplicate', deliveryId: offline.body.deliveryId } });

      socket = new WebSocket(`ws://127.0.0.1:${port}/_relay/connect`, { headers: {
        host: new URL(desktop.serverUrl).host, 'x-forwarded-proto': 'https', authorization: `Bearer ${desktop.credential}`
      } });
      const received = vi.fn();
      const frames = new Map<string, { path: string; data: Buffer[] }>();
      socket.on('message', raw => {
        const frame = JSON.parse(raw.toString());
        if (frame.type === 'request') frames.set(frame.id, { path: frame.path, data: [] });
        if (frame.type === 'request-data') frames.get(frame.id)?.data.push(Buffer.from(frame.data, 'base64'));
        if (frame.type !== 'request-end') return;
        const entry = frames.get(frame.id)!;
        frames.delete(frame.id);
        const envelope = JSON.parse(Buffer.concat(entry.data).toString());
        received(entry.path, envelope);
        for (const reply of [
          { type: 'response', status: 200, headers: { 'content-type': 'application/json' } },
          { type: 'response-data', data: Buffer.from('{"status":"accepted"}').toString('base64') },
          { type: 'response-end' }
        ]) socket!.send(JSON.stringify({ id: frame.id, ...reply }));
      });
      await once(socket, 'message');
      await vi.waitFor(() => expect(received).toHaveBeenCalledOnce(), { timeout: 5_000 });
      const [path, envelope] = received.mock.calls[0];
      expect(path).toBe('/api/v1/plugins/bots/http/connect');
      expect(envelope.signature).toBe(createHmac('sha256', relayKey).update(envelope.body).digest('hex'));
      expect(JSON.parse(envelope.body)).toMatchObject({ id: validId, test: false, payload: { event: 'deployed' } });
    } finally {
      socket?.terminate();
      await runtime?.close();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
