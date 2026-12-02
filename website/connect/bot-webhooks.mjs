import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { json, readJson } from './http.mjs';
import { ConnectError, credentialValid, digest } from './registry.mjs';
import { createBotWebhookQueue } from './bot-webhook-queue.mjs';

export const BOT_WEBHOOK_PATH = '/api/connect/bot-webhooks';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DELIVERY_ID = /^[A-Za-z0-9._~-]{1,128}$/;
const MAX_BYTES = 16 * 1024;
const MAX_WEBHOOKS = 1000;
const LOCAL_ERRORS = new Map([
  ['webhook_invalid_delivery', 400],
  ['webhook_not_found', 404],
  ['webhook_paused', 409],
  ['webhook_busy', 409],
  ['webhook_id_conflict', 409],
  ['webhook_payload_too_large', 413],
  ['webhook_capacity', 429],
  ['webhook_offline', 503],
  ['webhook_dispatch_unconfirmed', 503]
]);

const hmac = (key, value, encoding = 'hex') => createHmac('sha256', key).update(value).digest(encoding);
const token = () => randomBytes(32).toString('base64url');
const readBearer = request => /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
const equal = (left, right) => Buffer.byteLength(left) === Buffer.byteLength(right) && timingSafeEqual(Buffer.from(left), Buffer.from(right));

function createRateLimiter(now) {
  const buckets = new Map();
  return (key, limit) => {
    const time = now();
    if (buckets.size >= 3000) {
      for (const [id, row] of buckets) if (row.until <= time) buckets.delete(id);
    }
    let row = buckets.get(key);
    if (!row || row.until <= time) {
      if (!row && buckets.size >= 3000) throw new ConnectError('too_many_attempts', 429);
      row = { count: 0, until: time + 60_000 };
      buckets.set(key, row);
    }
    if (++row.count > limit) throw new ConnectError('too_many_attempts', 429);
  };
}

async function readDelivery(request) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new ConnectError('expected_json', 415);
  }
  if (Number(request.headers.get('content-length')) > MAX_BYTES) throw new ConnectError('body_too_large', 413);
  const reader = request.body?.getReader();
  if (!reader) throw new ConnectError('missing_body');
  let bytes = 0;
  const chunks = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) {
        void reader.cancel().catch(() => {});
        throw new ConnectError('body_too_large', 413);
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks, bytes);
  } finally {
    reader.releaseLock();
  }
}

function parsePayload(raw) {
  try {
    const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('object required');
    return parsed;
  } catch {
    throw new ConnectError('invalid_json');
  }
}

/** A scoped public receiver. The desktop owns the routine binding and run deduplication. */
export function createBotWebhooks({ db, registry, sessionSecret, dispatchPlugin, pluginId, now = Date.now, queueIntervalMs }) {
  const rate = createRateLimiter(now);
  const credentials = row => ({
    url: `${registry.accountUrl}${BOT_WEBHOOK_PATH}/${row.id}`,
    secret: hmac(sessionSecret, `bot-webhook:v1:${row.id}:${row.secret_salt}`, 'base64url')
  });
  const owned = async (query, id, principal) => (await query(
    'SELECT * FROM connect_bot_webhooks WHERE id=$1 AND server_id=$2 AND user_id=$3',
    [id, principal.id, principal.user_id]
  ))[0];

  async function forward(row, deliveryId, payload, test) {
    let body;
    try {
      body = JSON.stringify({ id: row.id, deliveryId, payload, test, issuedAt: now() });
    } catch {
      throw new ConnectError('invalid_json');
    }
    let result;
    try {
      result = await dispatchPlugin({
        accountId: row.user_id,
        serverId: row.server_id,
        pluginId,
        payload: { body, signature: hmac(row.relay_key, body) },
        timeoutMs: 8000
      });
    } catch (error) {
      if (error instanceof ConnectError && error.message === 'computer_offline') throw error;
      throw new ConnectError('webhook_dispatch_unconfirmed', 503);
    }
    const { status, error } = result?.body ?? {};
    if (result?.status >= 200 && result.status < 300 &&
      (test ? status === 'test' : status === 'accepted' || status === 'duplicate')) {
      return status;
    }
    if (typeof result?.status === 'number' && LOCAL_ERRORS.get(error) === result.status) {
      throw new ConnectError(error, result.status);
    }
    // An unrecognizable reply may be from a stale desktop or an interrupted delivery.
    throw new ConnectError('webhook_dispatch_unconfirmed', 503);
  }

  const queue = createBotWebhookQueue({
    db, sessionSecret, now, intervalMs: queueIntervalMs,
    forward: (row, deliveryId, payload) => forward(row, deliveryId, payload, false)
  });

  async function setEnabled(query, id, enabled) {
    if (enabled) {
      await query('DELETE FROM connect_bot_webhook_pauses WHERE webhook_id=$1', [id]);
    } else {
      await query('INSERT INTO connect_bot_webhook_pauses(webhook_id) VALUES($1) ON CONFLICT DO NOTHING', [id]);
    }
  }

  async function manage(request, clientKey) {
    rate(`manage:${clientKey}`, 60);
    const principal = await registry.authenticateServer(readBearer(request));
    if (!principal) throw new ConnectError('unauthorized', 401);
    const { id, action, relayKey, enabled, pluginId: callerPlugin } = await readJson(request);
    if (callerPlugin !== pluginId || typeof id !== 'string' || !UUID.test(id) ||
      !['create', 'rotate', 'delete', 'test', 'status', 'set-enabled'].includes(action) ||
      (action === 'create' && (!credentialValid(relayKey) || (enabled !== undefined && typeof enabled !== 'boolean'))) ||
      (action === 'set-enabled' && typeof enabled !== 'boolean')) {
      throw new ConnectError('invalid_webhook');
    }
    if (action === 'test') {
      const row = await owned(db.query, id, principal);
      if (!row) throw new ConnectError('webhook_not_found', 404);
      const deliveryId = randomUUID();
      return json({ status: await forward(row, deliveryId, {}, true), deliveryId });
    }
    return db.transaction(principal.user_id, async query => {
      const active = (await query(
        'SELECT id FROM connect_servers WHERE id=$1 AND user_id=$2 AND credential_hash=$3 AND revoked_at IS NULL',
        [principal.id, principal.user_id, principal.credential_hash]
      ))[0];
      if (!active) throw new ConnectError('unauthorized', 401);
      if (action === 'delete') {
        await query('DELETE FROM connect_bot_webhooks WHERE id=$1 AND server_id=$2 AND user_id=$3', [id, principal.id, principal.user_id]);
        return json({ deleted: true });
      }
      const row = await owned(query, id, principal);
      if (action === 'status' || action === 'set-enabled') {
        if (!row) throw new ConnectError('webhook_not_found', 404);
        if (action === 'status') return json(await queue.stats(query, id));
        await setEnabled(query, id, enabled);
        return json({ enabled });
      }
      if (action === 'rotate') {
        if (!row) throw new ConnectError('webhook_not_found', 404);
        const salt = token();
        await query('UPDATE connect_bot_webhooks SET secret_salt=$1 WHERE id=$2 AND server_id=$3 AND user_id=$4',
          [salt, id, principal.id, principal.user_id]);
        return json(credentials({ ...row, secret_salt: salt }));
      }
      if (row) {
        if (!equal(row.relay_key, relayKey)) throw new ConnectError('webhook_conflict', 409);
        return json(credentials(row));
      }
      const [{ count }] = await query('SELECT COUNT(*) AS count FROM connect_bot_webhooks WHERE server_id=$1 AND user_id=$2',
        [principal.id, principal.user_id]);
      if (Number(count) >= MAX_WEBHOOKS) throw new ConnectError('webhook_capacity', 429);
      const created = (await query(
        'INSERT INTO connect_bot_webhooks(id,server_id,user_id,relay_key,secret_salt) VALUES($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING RETURNING id,secret_salt',
        [id, principal.id, principal.user_id, relayKey, token()]
      ))[0];
      if (!created) throw new ConnectError('webhook_conflict', 409);
      if (enabled === false) await setEnabled(query, id, false);
      return json(credentials(created), 201);
    });
  }

  async function deliver(request, id, clientKey) {
    rate(`ingress:${clientKey}`, 120);
    const row = (await db.query(
      'SELECT w.* FROM connect_bot_webhooks w JOIN connect_servers s ON s.id=w.server_id AND s.user_id=w.user_id WHERE w.id=$1 AND s.revoked_at IS NULL AND s.credential_hash IS NOT NULL',
      [id]
    ))[0];
    if (!row) throw new ConnectError('webhook_not_found', 404);
    const { secret } = credentials(row);
    const signatureHeader = request.headers.get('x-hub-signature-256');
    const signature = /^sha256=([0-9a-f]{64})$/.exec(signatureHeader ?? '')?.[1];
    if (signatureHeader === null ? !equal(readBearer(request), secret) : !signature) {
      throw new ConnectError('unauthorized', 401);
    }
    const raw = await readDelivery(request);
    if (signature && !equal(signature, hmac(secret, raw))) throw new ConnectError('unauthorized', 401);
    rate(`trigger:${id}`, 30);
    // GitHub signs the body only. Its delivery headers cannot change the
    // receipt key for the same authenticated bytes.
    const deliveryId = (signature ? null : request.headers.get('idempotency-key')) ?? digest(raw);
    if (!DELIVERY_ID.test(deliveryId)) throw new ConnectError('webhook_invalid_delivery');
    const receipt = await queue.enqueue(row, deliveryId, parsePayload(raw));
    return json(receipt, 202);
  }

  return {
    close: () => queue.close(),
    drain: () => queue.kick(),
    async dispatch(request, clientKey) {
      try {
        const url = new URL(request.url);
        if (url.origin !== registry.accountUrl || (request.headers.has('origin') && request.headers.get('origin') !== registry.accountUrl)) {
          throw new ConnectError('untrusted_origin', 403);
        }
        const operation = url.pathname.replace(/\/$/, '').slice(BOT_WEBHOOK_PATH.length + 1);
        if (!url.pathname.startsWith(`${BOT_WEBHOOK_PATH}/`)) throw new ConnectError('webhook_not_found', 404);
        if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { allow: 'POST' });
        if (operation === 'manage') return await manage(request, clientKey);
        if (!UUID.test(operation)) throw new ConnectError('webhook_not_found', 404);
        return await deliver(request, operation, clientKey);
      } catch (error) {
        return error instanceof ConnectError ? json({ error: error.message }, error.status) : json({ error: 'webhook_unavailable' }, 503);
      }
    }
  };
}
