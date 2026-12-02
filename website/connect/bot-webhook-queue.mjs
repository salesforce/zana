import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { ConnectError, digest } from './registry.mjs';

const HOUR = 60 * 60_000;
// The desktop retains delivery IDs for at least this long after admission.
const DELIVERY_TTL_MS = 23 * HOUR;
const RECEIPT_TTL_MS = 24 * HOUR;
// Connect's signed relay requests time out after eight seconds.
const LEASE_MS = 30_000;
const MAX_PAYLOAD_BYTES = 16 * 1024;
const MAX_TRIGGER_QUEUE = 50;
const MAX_ACCOUNT_QUEUE = 500;
const MAX_ACCOUNT_RECEIPTS = 5000;
const BATCH = 8;

const retryable = new Set([
  'computer_offline',
  'webhook_offline',
  'webhook_busy',
  'webhook_capacity',
  'webhook_dispatch_unconfirmed'
]);
const terminal = new Set([
  'webhook_not_found',
  'webhook_paused',
  'webhook_id_conflict',
  'webhook_invalid_delivery',
  'webhook_payload_too_large'
]);

function payloadCodec(sessionSecret) {
  const key = createHmac('sha256', sessionSecret).update('connect-bot-webhook-queue:v1').digest();
  const associatedData = (owner, webhook, delivery) => Buffer.from(JSON.stringify([owner, webhook, delivery]));
  return {
    seal(value, owner, webhook, delivery) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(associatedData(owner, webhook, delivery));
      const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
    },
    open(row) {
      const sealed = Buffer.from(row.sealed_payload, 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12));
      decipher.setAAD(associatedData(row.user_id, row.webhook_id, row.delivery_id));
      decipher.setAuthTag(sealed.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString('utf8'));
    },
    clear() { key.fill(0); }
  };
}

const activeWebhook = `
  SELECT w.*, p.webhook_id AS paused
  FROM connect_bot_webhooks w
  JOIN connect_servers s ON s.id=w.server_id AND s.user_id=w.user_id
  LEFT JOIN connect_bot_webhook_pauses p ON p.webhook_id=w.id
  WHERE w.id=$1 AND w.user_id=$2 AND s.revoked_at IS NULL AND s.credential_hash IS NOT NULL
`;

export function createBotWebhookQueue({ db, sessionSecret, forward, now = Date.now, intervalMs = 1000 }) {
  const codec = payloadCodec(sessionSecret);
  let closed = false;
  let draining;

  async function enqueue(row, deliveryId, payload) {
    if (closed) throw new ConnectError('webhook_unavailable', 503);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new ConnectError('webhook_invalid_delivery');
    let data;
    try { data = JSON.stringify(payload); }
    catch { throw new ConnectError('webhook_invalid_delivery'); }
    if (typeof data !== 'string') throw new ConnectError('webhook_invalid_delivery');
    if (Buffer.byteLength(data) > MAX_PAYLOAD_BYTES) throw new ConnectError('webhook_payload_too_large', 413);
    const hash = digest(data);
    const sealed = codec.seal(data, row.user_id, row.id, deliveryId);
    return db.transaction(row.user_id, async query => {
      const [active] = await query(activeWebhook, [row.id, row.user_id]);
      if (!active || active.server_id !== row.server_id) throw new ConnectError('webhook_not_found', 404);
      if (active.secret_salt !== row.secret_salt || active.relay_key !== row.relay_key) throw new ConnectError('unauthorized', 401);
      const [previous] = await query(
        'SELECT payload_hash FROM connect_bot_webhook_deliveries WHERE webhook_id=$1 AND delivery_id=$2',
        [row.id, deliveryId]
      );
      if (previous) {
        if (previous.payload_hash !== hash) throw new ConnectError('webhook_id_conflict', 409);
        return { status: 'duplicate', deliveryId };
      }
      if (active.paused) throw new ConnectError('webhook_paused', 409);
      const at = now();
      const [account] = await query(`
        SELECT COUNT(*) AS receipts,
          COUNT(CASE WHEN state='queued' AND expires_at>$2 THEN 1 END) AS queued
        FROM connect_bot_webhook_deliveries WHERE user_id=$1 AND created_at>$3
      `, [row.user_id, at, at - RECEIPT_TTL_MS]);
      const [trigger] = await query(`
        SELECT COALESCE(MAX(queue_order),0) AS last_order,
          COUNT(CASE WHEN state='queued' AND expires_at>$2 THEN 1 END) AS queued
        FROM connect_bot_webhook_deliveries WHERE webhook_id=$1
      `, [row.id, at]);
      if (Number(account.receipts) >= MAX_ACCOUNT_RECEIPTS || Number(account.queued) >= MAX_ACCOUNT_QUEUE ||
          Number(trigger.queued) >= MAX_TRIGGER_QUEUE) throw new ConnectError('webhook_capacity', 429);
      await query(`
        INSERT INTO connect_bot_webhook_deliveries (
          webhook_id,delivery_id,user_id,queue_order,payload_hash,sealed_payload,state,created_at,expires_at,next_attempt_at
        ) VALUES ($1,$2,$3,$4,$5,$6,'queued',$7,$8,$7)
      `, [row.id, deliveryId, row.user_id, Number(trigger.last_order) + 1, hash, sealed, at, at + DELIVERY_TTL_MS]);
      return { status: 'queued', deliveryId };
    });
  }

  async function stats(query, webhookId) {
    const counts = { queued: 0, delivered: 0, failed: 0 };
    const rows = await query(`
      SELECT state, COUNT(*) AS count FROM connect_bot_webhook_deliveries
      WHERE webhook_id=$1 AND created_at>$2 GROUP BY state
    `, [webhookId, now() - RECEIPT_TTL_MS]);
    for (const row of rows) counts[row.state] = Number(row.count);
    return counts;
  }

  async function prune(at) {
    await db.query(`
      UPDATE connect_bot_webhook_deliveries
      SET state='failed', error_code='webhook_expired', sealed_payload=NULL, lease_token=NULL, lease_until=NULL
      WHERE (webhook_id,delivery_id) IN (
        SELECT webhook_id,delivery_id FROM connect_bot_webhook_deliveries
        WHERE state='queued' AND expires_at<=$1 AND (lease_until IS NULL OR lease_until<=$1)
        ORDER BY expires_at LIMIT 100
      ) AND state='queued' AND (lease_until IS NULL OR lease_until<=$1)
    `, [at]);
    await db.query(`
      UPDATE connect_bot_webhook_deliveries
      SET state='failed', error_code='webhook_not_found', sealed_payload=NULL, lease_token=NULL, lease_until=NULL
      WHERE (webhook_id,delivery_id) IN (
        SELECT q.webhook_id,q.delivery_id FROM connect_bot_webhook_deliveries q
        JOIN connect_bot_webhooks w ON w.id=q.webhook_id
        JOIN connect_servers s ON s.id=w.server_id AND s.user_id=w.user_id
        WHERE q.state='queued' AND (s.revoked_at IS NOT NULL OR s.credential_hash IS NULL)
          AND (q.lease_until IS NULL OR q.lease_until<=$1)
        LIMIT 100
      ) AND state='queued' AND (lease_until IS NULL OR lease_until<=$1)
    `, [at]);
    await db.query(`
      DELETE FROM connect_bot_webhook_deliveries WHERE (webhook_id,delivery_id) IN (
        SELECT webhook_id,delivery_id FROM connect_bot_webhook_deliveries WHERE created_at<=$1
        ORDER BY created_at LIMIT 100
      )
    `, [at - RECEIPT_TTL_MS]);
  }

  // The owner lock is shared with registration, pause, deletion and enqueue.
  async function claim(candidate) {
    return db.transaction(candidate.user_id, async query => {
      const [webhook] = await query(activeWebhook, [candidate.webhook_id, candidate.user_id]);
      if (!webhook || webhook.paused || closed) return;
      const at = now();
      const lease = randomUUID();
      const [delivery] = await query(`
        UPDATE connect_bot_webhook_deliveries AS q
        SET lease_token=$3,lease_until=$4,attempts=attempts+1
        WHERE q.webhook_id=$1 AND q.delivery_id=$2 AND q.state='queued'
          AND q.next_attempt_at<=$5 AND q.expires_at>$5 AND (q.lease_until IS NULL OR q.lease_until<=$5)
          AND NOT EXISTS (
            SELECT 1 FROM connect_bot_webhook_deliveries prior
            WHERE prior.webhook_id=q.webhook_id AND prior.state='queued'
              AND (prior.expires_at>$5 OR prior.lease_until>$5)
              AND prior.queue_order<q.queue_order
          )
        RETURNING *
      `, [candidate.webhook_id, candidate.delivery_id, lease, at + LEASE_MS, at]);
      if (delivery) return { webhook, delivery };
    });
  }

  async function attempt(candidate) {
    const claimed = await claim(candidate);
    if (!claimed) return;
    const { webhook, delivery } = claimed;
    let payload;
    let reason;
    try { payload = codec.open(delivery); }
    catch { reason = 'webhook_payload_unavailable'; }
    if (!reason) {
      try {
        const result = await forward(webhook, delivery.delivery_id, payload);
        if (result !== 'accepted' && result !== 'duplicate') reason = 'webhook_dispatch_unconfirmed';
      } catch (error) {
        const code = error instanceof ConnectError && error.message;
        reason = retryable.has(code) || terminal.has(code) ? code : 'webhook_dispatch_unconfirmed';
      }
    }
    const at = now();
    const next = at + Math.min(30_000, 1000 * 2 ** Math.min(delivery.attempts - 1, 5));
    const params = [delivery.webhook_id, delivery.delivery_id, delivery.lease_token];
    if (retryable.has(reason) && next < Number(delivery.expires_at)) {
      await db.query(`
        UPDATE connect_bot_webhook_deliveries
        SET next_attempt_at=$4,error_code=$5,lease_token=NULL,lease_until=NULL
        WHERE webhook_id=$1 AND delivery_id=$2 AND lease_token=$3
      `, [...params, next, reason]);
      return;
    }
    await db.query(`
      UPDATE connect_bot_webhook_deliveries
      SET state=$4,error_code=$5,sealed_payload=NULL,lease_token=NULL,lease_until=NULL
      WHERE webhook_id=$1 AND delivery_id=$2 AND lease_token=$3
    `, [...params, reason ? 'failed' : 'delivered', reason ?? null]);
  }

  async function drain() {
    const at = now();
    await prune(at);
    if (closed) return;
    const due = await db.query(`
      SELECT q.webhook_id,q.delivery_id,q.user_id
      FROM connect_bot_webhook_deliveries q
      JOIN connect_bot_webhooks w ON w.id=q.webhook_id AND w.user_id=q.user_id
      JOIN connect_servers s ON s.id=w.server_id AND s.user_id=q.user_id
      LEFT JOIN connect_bot_webhook_pauses p ON p.webhook_id=w.id
      WHERE q.state='queued' AND q.next_attempt_at<=$1 AND q.expires_at>$1
        AND (q.lease_until IS NULL OR q.lease_until<=$1)
        AND s.revoked_at IS NULL AND s.credential_hash IS NOT NULL AND p.webhook_id IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM connect_bot_webhook_deliveries prior
          WHERE prior.webhook_id=q.webhook_id AND prior.state='queued'
            AND (prior.expires_at>$1 OR prior.lease_until>$1)
            AND prior.queue_order<q.queue_order
        )
      ORDER BY q.next_attempt_at,q.created_at,q.webhook_id LIMIT $2
    `, [at, BATCH]);
    await Promise.allSettled(due.map(attempt));
  }

  function kick() {
    if (closed) return Promise.resolve();
    if (!draining) {
      // Failed DB operations leave the row pending or leased. The next pass
      // retries it with a fresh claim after the database or lease recovers.
      draining = drain().catch(() => {}).finally(() => { draining = undefined; });
    }
    return draining;
  }

  const timer = intervalMs > 0 ? setInterval(() => { void kick(); }, intervalMs) : undefined;
  timer?.unref();
  return {
    enqueue,
    kick,
    stats,
    async close() {
      closed = true;
      clearInterval(timer);
      await draining;
      codec.clear();
    }
  };
}
