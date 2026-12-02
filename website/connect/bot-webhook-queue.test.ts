import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createBotWebhookQueue } from './bot-webhook-queue.mjs';
import { openConnectDatabase } from './database.mjs';
import { ConnectError } from './registry.mjs';

const HOUR = 60 * 60_000;
const owner = 'webhook-owner';
const webhook = { id: 'webhook', user_id: owner, server_id: 'server', relay_key: 'relay-key', secret_salt: 'original-salt' };
const secret = 'queue-fixture-secret';
type Queue = ReturnType<typeof createBotWebhookQueue>;
type Forward = (target: typeof webhook, id: string, payload: object) => Promise<string>;
let directory: string;
let database: string;
let now: number;
let db: Awaited<ReturnType<typeof openConnectDatabase>>;
let workers: Queue[];

async function createWebhook(row = webhook) {
  await db.query(
    'INSERT INTO connect_servers(id,user_id,label,name,credential_hash,created_at) VALUES($1,$2,$1,$1,$1,$3)',
    [row.server_id, row.user_id, now]
  );
  await db.query(
    'INSERT INTO connect_bot_webhooks(id,server_id,user_id,relay_key,secret_salt) VALUES($1,$2,$3,$4,$5)',
    [row.id, row.server_id, row.user_id, row.relay_key, row.secret_salt]
  );
}

function worker(forward: Forward, sessionSecret = secret, intervalMs = 0) {
  const queue = createBotWebhookQueue({ db, sessionSecret, forward, now: () => now, intervalMs });
  workers.push(queue);
  return queue;
}

async function find(id: string) {
  return (await db.query('SELECT * FROM connect_bot_webhook_deliveries WHERE delivery_id=$1', [id]))[0];
}

beforeEach(async () => {
  now = 1_800_000_000_000;
  workers = [];
  directory = await mkdtemp(join(tmpdir(), 'connect-webhook-queue-'));
  database = join(directory, 'queue.sqlite');
  db = await openConnectDatabase(database, { production: false });
  await db.migrate();
  await createWebhook();
});

afterEach(async () => {
  await Promise.all(workers.map(queue => queue.close()));
  await db.close();
  await rm(directory, { recursive: true, force: true });
});

it('commits encrypted deliveries before acknowledging, then recovers them from the database after restart', async () => {
  const firstDispatch = vi.fn<Forward>().mockRejectedValue(new ConnectError('computer_offline', 503));
  const first = worker(firstDispatch);
  const payload = { 'private report': 'customer issue A', status: 'deployed' };
  await expect(first.enqueue(webhook, 'offline-event', payload)).resolves.toEqual({ status: 'queued', deliveryId: 'offline-event' });
  expect(firstDispatch).not.toHaveBeenCalled();
  const receipt = await find('offline-event');
  expect(receipt).toMatchObject({ state: 'queued', attempts: 0 });
  expect(receipt.sealed_payload).not.toContain('customer issue A');
  await first.kick();
  expect(firstDispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(webhook), 'offline-event', payload);
  expect(await find('offline-event')).toMatchObject({ state: 'queued', error_code: 'computer_offline', attempts: 1, next_attempt_at: now + 1000 });
  await first.close();
  await db.close();
  db = await openConnectDatabase(database, { production: false });

  const secondDispatch = vi.fn<Forward>().mockResolvedValue('accepted');
  const second = worker(secondDispatch);
  await second.kick();
  expect(secondDispatch).not.toHaveBeenCalled();
  now += 1000;
  await second.kick();
  expect(secondDispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(webhook), 'offline-event', payload);
  expect(await find('offline-event')).toMatchObject({ state: 'delivered', attempts: 2, error_code: null, sealed_payload: null });
  expect(await second.stats(db.query, webhook.id)).toEqual({ queued: 0, delivered: 1, failed: 0 });
  await expect(second.enqueue(webhook, 'offline-event', payload)).resolves.toEqual({ status: 'duplicate', deliveryId: 'offline-event' });
});

it('deduplicates concurrently, detects conflicting content, and rejects revoked or stale routing', async () => {
  const forward = vi.fn<Forward>().mockResolvedValue('accepted');
  const queue = worker(forward);
  const statuses = await Promise.all(Array.from({ length: 6 }, () => queue.enqueue(webhook, 'same-key', { event: 42 })));
  expect(statuses.map(item => item.status)).toEqual(['queued', ...Array(5).fill('duplicate')]);
  await expect(queue.enqueue(webhook, 'same-key', { event: 43 })).rejects.toMatchObject({ status: 409, message: 'webhook_id_conflict' });
  await expect(queue.enqueue({ ...webhook, server_id: 'other-server' }, 'other-key', {})).rejects.toMatchObject({ status: 404 });
  await expect(queue.enqueue({ ...webhook, user_id: 'other-owner' }, 'other-key', {})).rejects.toMatchObject({ status: 404 });
  await db.query('UPDATE connect_bot_webhooks SET secret_salt=$2 WHERE id=$1', [webhook.id, 'rotated']);
  await expect(queue.enqueue(webhook, 'other-key', {})).rejects.toMatchObject({ status: 401 });
  await queue.kick();
  expect(forward).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ secret_salt: 'rotated' }), 'same-key', { event: 42 });

  await queue.enqueue({ ...webhook, secret_salt: 'rotated' }, 'revoked-key', {});
  await db.query('UPDATE connect_servers SET revoked_at=$1 WHERE id=$2', [now, webhook.server_id]);
  await expect(queue.enqueue({ ...webhook, secret_salt: 'rotated' }, 'third-key', {})).rejects.toMatchObject({ status: 404 });
  await queue.kick();
  expect(await find('revoked-key')).toMatchObject({ state: 'failed', error_code: 'webhook_not_found', sealed_payload: null });
  expect(forward).toHaveBeenCalledTimes(1);
});

it('holds prior events while paused, rejects new events and cascades deletion', async () => {
  const forward = vi.fn<Forward>().mockResolvedValue('accepted');
  const queue = worker(forward);
  await queue.enqueue(webhook, 'before-pause', {});
  await db.query('INSERT INTO connect_bot_webhook_pauses(webhook_id) VALUES($1)', [webhook.id]);
  await expect(queue.enqueue(webhook, 'after-pause', {})).rejects.toMatchObject({ status: 409, message: 'webhook_paused' });
  await queue.kick();
  expect(forward).not.toHaveBeenCalled();
  expect(await queue.stats(db.query, webhook.id)).toEqual({ queued: 1, delivered: 0, failed: 0 });
  await db.query('DELETE FROM connect_bot_webhook_pauses WHERE webhook_id=$1', [webhook.id]);
  await queue.kick();
  expect(forward).toHaveBeenCalledTimes(1);
  await queue.enqueue(webhook, 'before-delete', {});
  await db.query('DELETE FROM connect_bot_webhooks WHERE id=$1', [webhook.id]);
  await queue.kick();
  expect(await find('before-pause')).toBeUndefined();
  expect(await find('before-delete')).toBeUndefined();
  expect(forward).toHaveBeenCalledTimes(1);
});

it('preserves order on a single trigger and allows other triggers to progress during backoff', async () => {
  const other = { ...webhook, id: 'other-webhook', server_id: 'other-server' };
  await createWebhook(other);
  let attempts = 0;
  const forward = vi.fn<Forward>(async (_, id) => {
    if (id !== 'z-first') return 'accepted';
    if (++attempts === 1) throw new ConnectError('webhook_busy', 409);
    return 'duplicate';
  });
  const queue = worker(forward);
  await queue.enqueue(webhook, 'z-first', {});
  await queue.enqueue(webhook, 'a-second', {});
  await queue.enqueue(other, 'independent', {});
  await queue.kick();
  expect(forward.mock.calls.map(([, id]) => id).sort()).toEqual(['independent', 'z-first']);
  expect(await find('independent')).toMatchObject({ state: 'delivered' });
  await queue.kick();
  expect(forward).toHaveBeenCalledTimes(2);
  now += 1000;
  await queue.kick();
  expect(await find('z-first')).toMatchObject({ state: 'delivered' });
  expect(await find('a-second')).toMatchObject({ state: 'queued', attempts: 0 });
  await queue.kick();
  expect(forward.mock.calls.slice(2).map(([, id]) => id)).toEqual(['z-first', 'a-second']);
});

it('retries temporary failures with the same delivery ID and scrubs payloads after terminal responses', async () => {
  const forward = vi.fn<Forward>()
    .mockRejectedValueOnce(new ConnectError('webhook_offline', 503))
    .mockRejectedValueOnce(new ConnectError('webhook_busy', 409))
    .mockRejectedValueOnce(new ConnectError('webhook_capacity', 429))
    .mockRejectedValueOnce(new ConnectError('webhook_dispatch_unconfirmed', 503))
    .mockRejectedValueOnce(new Error('Internal sensitive details'))
    .mockResolvedValueOnce('invalid-result')
    .mockResolvedValueOnce('duplicate')
    .mockRejectedValueOnce(new ConnectError('webhook_paused', 409));
  const queue = worker(forward);
  await queue.enqueue(webhook, 'retry-key', { subject: 'update' });
  for (const delay of [1000, 2000, 4000, 8000, 16_000, 30_000]) {
    await queue.kick();
    expect(await find('retry-key')).toMatchObject({ state: 'queued', next_attempt_at: now + delay });
    now += delay;
  }
  await queue.kick();
  expect(await find('retry-key')).toMatchObject({ state: 'delivered', sealed_payload: null, attempts: 7 });
  expect(forward.mock.calls.map(([, id]) => id)).toEqual(Array(7).fill('retry-key'));
  await queue.enqueue(webhook, 'desktop-paused', { subject: 'update' });
  await queue.kick();
  expect(await find('desktop-paused')).toMatchObject({ state: 'failed', sealed_payload: null, error_code: 'webhook_paused' });
  expect(await queue.stats(db.query, webhook.id)).toEqual({ queued: 0, failed: 1, delivered: 1 });
});

it('expires offline payloads before the desktop dedupe horizon and prunes receipts after one day', async () => {
  const forward = vi.fn<Forward>().mockResolvedValue('accepted');
  const queue = worker(forward);
  await queue.enqueue(webhook, 'stale', { data: 'event payload' });
  now += 23 * HOUR;
  await queue.kick();
  expect(forward).not.toHaveBeenCalled();
  expect(await find('stale')).toMatchObject({ state: 'failed', sealed_payload: null, error_code: 'webhook_expired' });
  expect(await queue.stats(db.query, webhook.id)).toEqual({ queued: 0, delivered: 0, failed: 1 });
  now += HOUR;
  await queue.kick();
  expect(await find('stale')).toBeUndefined();
  expect(await queue.stats(db.query, webhook.id)).toEqual({ queued: 0, delivered: 0, failed: 0 });
});

it('prevents simultaneous claims and fences a response from an expired lease', async () => {
  let reply: ((status: string) => void) | undefined;
  const oldForward = vi.fn<Forward>(() => new Promise(resolve => { reply = resolve; }));
  const newForward = vi.fn<Forward>().mockResolvedValue('duplicate');
  const first = worker(oldForward);
  const second = worker(newForward);
  await first.enqueue(webhook, 'uncertain', {});
  const draining = first.kick();
  try {
    await vi.waitFor(() => expect(oldForward).toHaveBeenCalledOnce());
    expect(first.kick()).toBe(draining);
    await second.kick();
    expect(newForward).not.toHaveBeenCalled();
    now += 30_001;
    await second.kick();
    expect(newForward).toHaveBeenCalledOnce();
    expect(await find('uncertain')).toMatchObject({ state: 'delivered', attempts: 2, sealed_payload: null });
  } finally {
    reply?.('unexpected');
    await draining;
  }
  expect(await find('uncertain')).toMatchObject({ state: 'delivered', attempts: 2, error_code: null });
});

it('rejects oversized and non-object payloads, caps pending events, and leaves receipts retriable when shut down', async () => {
  const queue = worker(vi.fn<Forward>());
  await expect(queue.enqueue(webhook, 'large', { content: 'a'.repeat(16 * 1024) })).rejects.toMatchObject({ status: 413 });
  await expect(queue.enqueue(webhook, 'array', [])).rejects.toMatchObject({ status: 400 });
  await expect(queue.enqueue(webhook, 'null', null)).rejects.toMatchObject({ status: 400 });
  for (let index = 0; index < 50; index++) await queue.enqueue(webhook, `event-${index}`, {});
  await expect(queue.enqueue(webhook, 'overflow', {})).rejects.toMatchObject({ status: 429, message: 'webhook_capacity' });
  await expect(queue.enqueue(webhook, 'event-1', {})).resolves.toMatchObject({ status: 'duplicate' });
  await queue.close();
  await queue.kick();
  await expect(queue.enqueue(webhook, 'stopped', {})).rejects.toMatchObject({ status: 503 });
  expect(await queue.stats(db.query, webhook.id)).toEqual({ queued: 50, delivered: 0, failed: 0 });
});

it('drains on its timer and scrubs payloads that cannot be decrypted after a secret change', async () => {
  const original = worker(vi.fn<Forward>());
  await original.enqueue(webhook, 'old-secret', { private: 'sensitive payload' });
  await original.close();
  const forward = vi.fn<Forward>().mockResolvedValue('accepted');
  const changed = worker(forward, 'changed-secret', 1);
  await vi.waitFor(async () => expect(await find('old-secret')).toMatchObject({
    state: 'failed', sealed_payload: null, error_code: 'webhook_payload_unavailable'
  }));
  expect(forward).not.toHaveBeenCalled();
  await changed.enqueue(webhook, 'new-secret', {});
  await vi.waitFor(() => expect(forward).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(webhook), 'new-secret', {}));
});

it.skipIf(!process.env.ZCC_CONNECT_TEST_DATABASE_URL)('serializes admission and claims across independent Postgres connections', async () => {
  const uri = process.env.ZCC_CONNECT_TEST_DATABASE_URL!;
  const firstDb = await openConnectDatabase(uri, { production: true });
  const secondDb = await openConnectDatabase(uri, { production: true });
  const row = { ...webhook, id: randomUUID(), user_id: randomUUID(), server_id: randomUUID() };
  const forward = vi.fn<Forward>().mockResolvedValue('accepted');
  const first = createBotWebhookQueue({ db: firstDb, sessionSecret: secret, forward, intervalMs: 0 });
  const second = createBotWebhookQueue({ db: secondDb, sessionSecret: secret, forward, intervalMs: 0 });
  try {
    await firstDb.migrate();
    await firstDb.query(
      'INSERT INTO connect_servers(id,user_id,label,name,credential_hash,created_at) VALUES($1,$2,$1,$1,$1,$3)',
      [row.server_id, row.user_id, Date.now()]
    );
    await firstDb.query(
      'INSERT INTO connect_bot_webhooks(id,server_id,user_id,relay_key,secret_salt) VALUES($1,$2,$3,$4,$5)',
      [row.id, row.server_id, row.user_id, row.relay_key, row.secret_salt]
    );
    const receipts = await Promise.all([first, second].map(queue => queue.enqueue(row, 'event', { event: 'release' })));
    expect(receipts.map(receipt => receipt.status).sort()).toEqual(['duplicate', 'queued']);
    await Promise.all([first.kick(), second.kick()]);
    expect(forward).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(row), 'event', { event: 'release' });
    expect(await first.stats(firstDb.query, row.id)).toEqual({ queued: 0, delivered: 1, failed: 0 });
  } finally {
    try {
      await Promise.all([first.close(), second.close()]);
      await firstDb.query('DELETE FROM connect_servers WHERE id=$1 AND user_id=$2', [row.server_id, row.user_id]);
    } finally {
      await Promise.all([firstDb.close(), secondDb.close()]);
    }
  }
});
