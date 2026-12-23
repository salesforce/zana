import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { openConnectDatabase } from './database.mjs';
import { pruneLedger, ledgerItems } from './continuity-ledger.mjs';
import {
  ContinuityError, createAuthority, LEASE_MS, MAX_ARCHIVE, operate, RETURN_MS, validateRequest
} from './continuity-authority.mjs';

const ENDPOINT = '/v1/continuity';
const MAX_BODY = 2 * 1024 * 1024;
const MAX_STATE = 8 * 1024 * 1024;
const secret = () => randomBytes(32).toString('base64url');
const tokenHash = token => createHash('sha256').update(token).digest('hex');
const safeLabel = (value) => typeof value === 'string' && value.trim() && value.length <= 80 && !/[\x00-\x1f\x7f]/.test(value);
const reject = (code, status = 400) => { throw new ContinuityError(code, status); };

function endpoint(input, production) {
  let url;
  try { url = new URL(input); } catch { reject('invalid_url'); }
  if (url.hostname === 'localhost' && url.protocol === 'http:') url.hostname = '127.0.0.1';
  const loopback = ['127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.origin.length + ENDPOINT.length > 2048 || url.username || url.password || url.hash || url.search || !['/', ENDPOINT].includes(url.pathname) ||
      (url.protocol !== 'https:' && (production || !loopback || url.protocol !== 'http:'))) reject('invalid_url');
  return url.origin + ENDPOINT;
}

async function migrate(db) {
  await db.transaction('continuity:schema', async query => {
    await query(`CREATE TABLE IF NOT EXISTS continuity_assistants (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL UNIQUE,
      state TEXT NOT NULL
    )`);
    await query(`CREATE TABLE IF NOT EXISTS continuity_devices (
      id TEXT PRIMARY KEY,
      assistant_id TEXT NOT NULL REFERENCES continuity_assistants(id),
      proof_hash TEXT NOT NULL UNIQUE
    )`);
    await query('CREATE INDEX IF NOT EXISTS continuity_membership ON continuity_devices(assistant_id)');
    await query(`CREATE TABLE IF NOT EXISTS continuity_archive (
      assistant_id TEXT NOT NULL REFERENCES continuity_assistants(id),
      work_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      digest TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      item TEXT,
      PRIMARY KEY (assistant_id, work_id),
      UNIQUE (assistant_id, ordinal)
    )`);
  });
}

// Keep duplicate protection independent of how much history fits in one
// reply. The UI acknowledges only after local delivery and checkpointing.
async function acknowledge(query, state, assistantId, ids) {
  const rows = ledgerItems(state.ledger);
  const byId = new Map(rows.map(row => [row.id, row]));
  const acknowledged = new Set(state.acknowledged);
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) {
      const [archived] = await query('SELECT work_id FROM continuity_archive WHERE assistant_id=$1 AND work_id=$2',
        [assistantId, id]);
      if (!archived) reject('ack_rejected', 409);
    } else {
      if (row.status !== 'completed' && row.status !== 'cancelled') reject('ack_rejected', 409);
      acknowledged.add(id);
    }
  }
  // The recent window is bounded by both count and bytes. Unacknowledged
  // work can exceed this target but is never removed to make room.
  let bytes = 0;
  const archived = [];
  for (const [index, row] of rows.entries()) {
    const serialized = JSON.stringify(row);
    bytes += Buffer.byteLength(serialized);
    if (index < 64 && bytes <= 1536 * 1024) continue;
    if (!acknowledged.has(row.id) || state.archived >= MAX_ARCHIVE) continue;
    archived.push({ row, serialized });
  }
  // Write consumed IDs and prune the live ledger in the same transaction.
  // Older payloads expire, but consumed IDs can never become runnable again.
  const removed = [];
  for (const { row, serialized } of archived.reverse()) {
    if (state.archived >= MAX_ARCHIVE) break;
    await query(`INSERT INTO continuity_archive(assistant_id,work_id,kind,digest,ordinal,item)
      VALUES($1,$2,$3,$4,$5,$6)`, [assistantId, row.id, row.kind, row.digest, ++state.archived, serialized]);
    acknowledged.delete(row.id);
    removed.push(row.id);
  }
  if (removed.length) {
    pruneLedger(state.ledger, removed);
    await query('UPDATE continuity_archive SET item=NULL WHERE assistant_id=$1 AND ordinal>$2 AND ordinal<=$3',
      [assistantId, state.archived - 512 - removed.length, state.archived - 512]);
  }
  state.acknowledged = [...acknowledged];
}

async function readRequest(request) {
  if (request.method !== 'POST' || request.url !== ENDPOINT) reject('not_found', 404);
  if (request.headers.origin || request.headersDistinct.authorization?.length !== 1) reject('forbidden', 403);
  const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization ?? '');
  if (!bearer) reject('forbidden', 403);
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers['content-type'] ?? '') ||
      request.headers['content-encoding']) reject('expected_json', 415);
  if (Number(request.headers['content-length'] ?? 0) > MAX_BODY) reject('body_too_large', 413);
  let bytes = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > MAX_BODY) reject('body_too_large', 413);
    chunks.push(chunk);
  }
  try {
    return { token: bearer[1], body: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) };
  } catch {
    reject('invalid_request');
  }
}

/**
 * A private, independently deployable authority. Every command, including
 * a heartbeat, authenticates under the same database lock used by revocation.
 * The account ID is selected when provisioning, never supplied by a worker.
 */
export async function openContinuityCoordinator({
  databaseUrl, production = process.env.NODE_ENV === 'production', now, leaseMs = LEASE_MS, returnMs = RETURN_MS
} = {}) {
  if (typeof databaseUrl !== 'string' || !databaseUrl.trim()) reject('database_required');
  const postgres = /^postgres(ql)?:\/\//.test(databaseUrl);
  if ((postgres || production) && (now || leaseMs !== LEASE_MS || returnMs !== RETURN_MS)) reject('test_clock_forbidden');
  if (!Number.isSafeInteger(leaseMs) || leaseMs <= 0 || !Number.isSafeInteger(returnMs) || returnMs < 0) reject('invalid_timing');
  const db = await openConnectDatabase(databaseUrl, { production });
  try { await migrate(db); }
  catch (error) { await db.close(); throw error; }
  const timeSql = postgres
    ? 'SELECT FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint AS ms'
    : "SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER) AS ms";

  /** The optional writer commits invite files before the transaction commits. */
  async function provision({ accountId, url, names }, writeInvites) {
    if (!safeLabel(accountId) || !Array.isArray(names) || names.length < 2 || names.length > 3 ||
        names.some(n => !safeLabel(n)) || new Set(names.map(n => n.trim().toLowerCase())).size !== names.length)
      reject('invalid_membership');
    const address = endpoint(url, production);
    const assistantId = randomUUID(), key = secret();
    const members = names.map(name => ({ name: name.trim(), id: randomUUID() }));
    const configs = members.map(({ id }, i) => ({
      version: 1, url: address, assistantId, deviceId: id, token: secret(), key, role: i ? 'standby' : 'controller'
    }));
    await db.transaction('continuity:account:' + accountId.trim(), async query => {
      const [existing] = await query('SELECT id FROM continuity_assistants WHERE account_id=$1', [accountId.trim()]);
      if (existing) reject('already_provisioned', 409);
      await query('INSERT INTO continuity_assistants(id,account_id,state) VALUES($1,$2,$3)',
        [assistantId, accountId.trim(), JSON.stringify(createAuthority(members))]);
      for (const c of configs) {
        await query('INSERT INTO continuity_devices(id,assistant_id,proof_hash) VALUES($1,$2,$3)',
          [c.deviceId, assistantId, tokenHash(c.token)]);
      }
      if (writeInvites) await writeInvites(configs);
    });
    return configs;
  }

  async function transact(token, body, operator) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) reject('forbidden', 403);
    validateRequest(body);
    const { assistantId, deviceId } = body;
    return db.transaction('continuity:assistant:' + assistantId, async query => {
      const [row] = await query(`SELECT a.state FROM continuity_assistants a
        JOIN continuity_devices d ON a.id=d.assistant_id WHERE a.id=$1 AND d.id=$2 AND d.proof_hash=$3`,
        [assistantId, deviceId, tokenHash(token)]);
      if (!row) reject('forbidden', 403);
      // Sample database time after acquiring the transaction lock, never at
      // arrival or from a client's timestamp. Refuse backward time movement.
      const time = now ? now() : Number((await query(timeSql))[0].ms);
      const state = JSON.parse(row.state);
      const [archived] = body.op === 'work' && body.command.op === 'enqueue'
        ? await query('SELECT kind,digest,item FROM continuity_archive WHERE assistant_id=$1 AND work_id=$2',
          [assistantId, body.command.id]) : [];
      const result = operate(state, body, time, { leaseMs, returnMs, archived, operator });
      if (body.op !== 'status' || operator) {
        if (body.op === 'ack') {
          await acknowledge(query, state, assistantId, body.ids);
          result.items = ledgerItems(state.ledger);
        }
        if (operator?.action === 'quarantine') {
          await query('DELETE FROM continuity_devices WHERE assistant_id=$1', [assistantId]);
        }
        if (operator?.action === 'add' || operator?.action === 'quarantine') {
          await query('INSERT INTO continuity_devices(id,assistant_id,proof_hash) VALUES($1,$2,$3)',
            [operator.id, assistantId, tokenHash(operator.token)]);
          const member = state.devices.find(d => d.id === operator.id);
          await operator.write({ deviceId: member.id, priority: member.priority, token: operator.token });
        }
        if (body.op === 'revoke' || body.op === 'retire') {
          for (const d of state.devices.filter(d => d.revoked)) {
            await query('DELETE FROM continuity_devices WHERE id=$1 AND assistant_id=$2', [d.id, assistantId]);
          }
        }
        const serialized = JSON.stringify(state);
        if (Buffer.byteLength(serialized) > MAX_STATE) reject('state_limit', 409);
        await query('UPDATE continuity_assistants SET state=$1 WHERE id=$2', [serialized, assistantId]);
      }
      return result;
    });
  }

  // HTTP callers cannot reach this path. An operator needs both the private
  // controller file and direct database access to replace device grants.
  async function administer({ token, assistantId, deviceId }, { action, name, confirmed }, write) {
    if (!['add', 'quarantine', 'reconcile'].includes(action) ||
        (action === 'reconcile' ? confirmed !== true : typeof write !== 'function') ||
        (action === 'add' && !safeLabel(name))) reject('invalid_operation');
    const op = { action, name: name?.trim(), write, token: secret(), id: action === 'add' ? randomUUID() : deviceId };
    const state = await transact(token, { assistantId, deviceId, sessionId: randomUUID(), op: 'status' }, op);
    return { status: { add: 'added', quarantine: 'quarantined', reconcile: 'reconciled' }[action],
      paused: state.paused, epoch: state.epoch };
  }

  const request = (token, body) => transact(token, body);
  let server;
  async function listen({ port = 0 } = {}) {
    if (server) reject('already_listening');
    server = createServer({ requestTimeout: 15000, headersTimeout: 8000, maxHeaderSize: 8192 }, async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      try {
        const { token, body } = await readRequest(req);
        res.end(JSON.stringify(await request(token, body)));
      } catch (error) {
        const known = error instanceof ContinuityError;
        res.statusCode = known ? error.status : 503;
        res.setHeader('Connection', 'close');
        res.end(JSON.stringify({ error: known ? error.code : 'unavailable' }));
      }
    });
    server.maxConnections = 64;
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
    return 'http://127.0.0.1:' + server.address().port + ENDPOINT;
  }
  async function close() {
    if (server?.listening) {
      await new Promise(resolve => {
        server.close(resolve);
        server.closeIdleConnections();
      });
    }
    await db.close();
  }
  return { provision, request, listen, close, administer };
}
