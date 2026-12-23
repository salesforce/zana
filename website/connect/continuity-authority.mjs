import { createLedger, applyLedger, ledgerItems } from './continuity-ledger.mjs';

export const LEASE_MS = 30_000;
export const RETURN_MS = 120_000;
export const SNAPSHOT_BYTES = 1024 * 1024;
const MAX_AUDIT = 100;
export const MAX_ARCHIVE = 1_000_000;
const workId = id => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fields = {
  status: [], ack: ['epoch', 'ids'], beat: ['ready', 'revision'], activate: ['snapshot'],
  work: ['epoch', 'command'], checkpoint: ['epoch', 'revision', 'snapshot'],
  profile: ['epoch', 'revision', 'snapshot'],
  pause: ['epoch'], resume: ['epoch'], policy: ['epoch', 'returnMode'],
  revoke: ['epoch', 'targetId'], transfer: ['epoch', 'targetId'],
  release: ['epoch', 'revision'], retire: ['epoch', 'revision']
};
export class ContinuityError extends Error {
  constructor(code, status = 409) {
    super(code);
    this.code = code;
    this.status = status;
  }
}
const fail = (code, status) => { throw new ContinuityError(code, status); };
const uuid = (x) => typeof x === 'string' && UUID.test(x);
const count = (x) => Number.isSafeInteger(x) && x >= 0;
const object = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

export function validateRequest(body) {
  if (!object(body) || typeof body.op !== 'string' || !Object.hasOwn(fields, body.op) ||
      !uuid(body.assistantId) || !uuid(body.deviceId) || !uuid(body.sessionId)) fail('invalid_request', 400);
  const extra = fields[body.op];
  const allowed = ['op', 'assistantId', 'deviceId', 'sessionId', ...extra];
  if (Object.keys(body).length !== allowed.length || allowed.some(k => !Object.hasOwn(body, k)) ||
      (extra.includes('epoch') && !count(body.epoch)) || (extra.includes('revision') && !count(body.revision)) ||
      (extra.includes('targetId') && !uuid(body.targetId)) ||
      (body.op === 'beat' && typeof body.ready !== 'boolean') ||
      (body.op === 'ack' && (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > 64 ||
        !body.ids.every(workId) || new Set(body.ids).size !== body.ids.length)) ||
      (body.op === 'policy' && !['automatic', 'manual'].includes(body.returnMode)) ||
      (body.op === 'work' && (!object(body.command) || !workId(body.command.id) || typeof body.command.op !== 'string')) ||
      (extra.includes('snapshot') && (typeof body.snapshot !== 'string' || !body.snapshot.trim() ||
        Buffer.byteLength(body.snapshot) > SNAPSHOT_BYTES))) fail('invalid_request', 400);
}

function member({ id, name }, priority) {
  return { id, name, priority, session: null, lastSeenAt: 0, since: null, ready: false, revision: 0, revoked: false };
}

/** Only ciphertext and routing metadata live here. Device proofs are verified separately. */
export function createAuthority(devices) {
  return {
    version: 1, activated: false, paused: false, retired: false, returnMode: 'automatic',
    epoch: 0, lease: null, drain: null, revision: 0, snapshot: null, events: [], lastTime: 0,
    devices: devices.map(member),
    quarantined: false, acknowledged: [], archived: 0, ledger: createLedger()
  };
}

/**
 * Called with an authenticated request under the assistant's database lock.
 * A boot session, device and epoch fence every dispatch. Expiry alone never
 * turns an ambiguous external action into a fresh request.
 */
export function operate(state, body, now, { leaseMs = LEASE_MS, returnMs = RETURN_MS, operator, archived } = {}) {
  const { sessionId, deviceId } = body;
  // Local operator commands are supplied out of band. The POST parser
  // rejects these names and never deserializes options from the wire.
  const op = operator?.action ?? body.op;
  if (state.version !== 1 || !count(now) || now < state.lastTime || !count(now + leaseMs)) fail('clock_unavailable', 503);
  const device = state.devices.find(d => d.id === deviceId && !d.revoked);
  if (!device) fail('forbidden', 403);
  const controller = state.devices[0];
  const isController = controller === device;
  const audit = (kind, id = deviceId) => {
    state.events.unshift({ at: now, kind, deviceId: id });
    state.events.length = Math.min(MAX_AUDIT, state.events.length);
  };
  const live = () => state.lease && state.lease.expiresAt > now && !state.paused && !state.retired;
  const own = () => Boolean(live() && state.lease.deviceId === deviceId && state.lease.sessionId === sessionId);
  const present = d => d && !d.revoked && d.session && d.lastSeenAt + leaseMs > now;
  const ready = d => Boolean(present(d) && d.ready && d.revision === state.revision);
  const target = () => state.devices.find(d => d.id === state.drain?.targetId);
  const admin = () => { if (!isController) fail('controller_required', 403); };
  const owner = () => { if (!own()) fail('not_owner'); };
  const current = () => { if (body.revision !== state.revision) fail('stale_revision'); };
  const changeEpoch = () => {
    if (!count(state.epoch + 1)) fail('epoch_exhausted', 503);
    state.epoch++;
    for (const item of ledgerItems(state.ledger)) {
      if (item.status === 'claimed' || item.status === 'dispatched') {
        applyLedger(state.ledger, { op: 'recover', id: item.id }, state.epoch, now);
      }
    }
    state.lease = null;
    state.drain = null;
  };
  const grant = (next) => {
    changeEpoch();
    // A deliberate handoff away from a healthy laptop must not instantly
    // trigger automatic return based on the previous owner's uptime.
    if (next !== controller && ready(controller)) controller.since = now;
    state.lease = { deviceId: next.id, sessionId: next.session, expiresAt: now + leaseMs };
    audit('acquired', next.id);
  };
  const heartbeat = (healthy, revision) => {
    // Future revisions are not acknowledgements. An old acknowledgement
    // may refresh presence, but it never extends an owner's lease.
    if (revision > state.revision) fail('stale_revision');
    if (!present(device) || device.session !== sessionId || !device.ready) device.since = null;
    device.session = sessionId;
    device.ready = healthy;
    device.revision = revision;
    device.since = healthy ? device.since ?? now : null;
    device.lastSeenAt = now;
  };
  const choose = () => {
    if (!state.activated || state.paused) return;
    const queued = target();
    if (queued && ready(queued)) state.drain.catchUpUntil = now + leaseMs;
    if (queued && (!present(queued) || !queued.ready || queued.session !== state.drain.sessionId ||
        now >= state.drain.catchUpUntil)) {
      audit('transfer_cancelled', queued.id);
      state.drain = null;
    }
    if (!live()) {
      const next = ready(target()) ? target() : state.devices.find(ready);
      // A live heartbeat from the elected process is required. A stale
      // priority record can only delay, never fabricate, an acquisition.
      if (next === device) grant(device);
      return;
    }
    if (own() && ready(device)) state.lease.expiresAt = now + leaseMs;
    if (!state.drain && state.returnMode === 'automatic' && state.lease.deviceId !== controller.id &&
        ready(controller) && controller.since !== null && now - controller.since >= returnMs) {
      state.drain = { targetId: controller.id, sessionId: controller.session, automatic: true, catchUpUntil: now + leaseMs };
      audit('return_requested', controller.id);
    }
  };

  // An operator process may submit a display-only event using a separate
  // session on the controller or current owner. This exception conveys no
  // right to execute work, renew the lease, or change any control state.
  const eventIngress = op === 'work' && body.command.op === 'enqueue' && body.command.kind === 'event';
  let item;
  if (op !== 'status') {
    if (state.retired) fail('retired');
    // Knowing the latest epoch cannot let an old process reuse the credentials
    // of a still-running owner to change either execution or control state.
    if (!operator && !eventIngress && live() && state.lease.deviceId === deviceId && !own())
      fail(op === 'work' ? 'not_owner' : 'session_in_use');
    if (Object.hasOwn(body, 'epoch') && body.epoch !== state.epoch) fail('stale_epoch');
    if (!state.activated && !['beat', 'activate', 'add'].includes(op)) fail('not_activated');
    if (state.quarantined && ['resume', 'retire', 'add', 'quarantine'].includes(op)) fail('reconciliation_required');
    state.lastTime = now;
  }
  switch (op) {
    case 'status':
      break;
    case 'ack':
      admin();
      break;
    case 'add': {
      admin();
      const slot = state.devices.findIndex(d => d.revoked);
      const priority = slot > 0 ? slot : state.devices.length;
      if (priority >= 3) fail('membership_full');
      if (state.devices.some(d => !d.revoked && d.name.toLowerCase() === operator.name.toLowerCase())) fail('duplicate_name');
      state.devices[priority] = member(operator, priority);
      audit('enrolled', operator.id);
      break;
    }
    case 'quarantine':
      admin();
      state.paused = true;
      state.quarantined = true;
      // A restored copy can predate issued leases. Replace every valid
      // credential in this same transaction and fence old work by epoch.
      state.epoch = Math.max(state.epoch, now);
      changeEpoch();
      state.devices = state.devices.map((d, i) => ({ ...member(d, i), revoked: i !== 0 }));
      audit('restore_quarantined');
      break;
    case 'reconcile':
      admin();
      if (!state.quarantined || !state.paused) fail('not_quarantined');
      if (ledgerItems(state.ledger).some(row => !['completed', 'cancelled'].includes(row.status))) fail('pending_work');
      state.quarantined = false;
      changeEpoch();
      audit('reconciled');
      break;
    case 'activate':
      admin();
      if (state.activated) fail('already_activated');
      state.snapshot = body.snapshot;
      state.revision = 1;
      state.activated = true;
      heartbeat(true, state.revision);
      audit('activated');
      grant(controller);
      break;
    case 'beat':
      heartbeat(body.ready, body.revision);
      choose();
      break;
    case 'profile':
    case 'checkpoint':
      if (op === 'profile') {
        admin();
        if (state.paused) fail('paused');
      } else owner();
      current();
      if (!count(state.revision + 1)) fail('revision_exhausted');
      state.snapshot = body.snapshot;
      state.revision++;
      // A controller may update the profile while a backup executes. That
      // backup must acknowledge the new revision before claiming new work.
      if (device.session === sessionId) device.revision = state.revision;
      if (op === 'profile') audit('profile_updated');
      break;
    case 'work': {
      const cmd = body.command;
      if (['complete', 'resolve'].includes(cmd.op) && (typeof cmd.receipt !== 'string' ||
          !cmd.receipt.trim() || Buffer.byteLength(cmd.receipt) > 128)) fail('work_rejected');
      const review = cmd.op === 'resolve' || cmd.op === 'cancel';
      if (state.paused && !review) fail('paused');
      if (cmd.op === 'recover') fail('forbidden', 403);
      // A paused or standby controller can review receipts without running
      // anything. No other device can close the operator's review queue.
      if (review) admin();
      if (eventIngress) {
        if (!live() || !ready(state.devices.find(d => d.id === state.lease.deviceId))) fail('not_ready');
        if (!isController && state.lease.deviceId !== deviceId) fail('not_owner');
        if (state.drain) fail('draining');
        if (Object.keys(cmd).some(k => !['id', 'op', 'kind', 'digest', 'payload'].includes(k))) fail('work_rejected');
      }
      const ingress = cmd.op === 'enqueue' && (isController || eventIngress);
      if (!review && !ingress) owner();
      if (['enqueue', 'claim', 'dispatch'].includes(cmd.op) && !ingress) {
        if (!ready(device)) fail('not_ready');
        if (state.drain) fail('draining');
      }
      if (cmd.op === 'enqueue' && archived) {
        if (archived.kind !== cmd.kind || archived.digest !== cmd.digest ||
            typeof cmd.payload !== 'string' || !cmd.payload.trim() || Buffer.byteLength(cmd.payload) > 65536 ||
            Object.keys(cmd).some(k => !['id', 'op', 'kind', 'digest', 'payload'].includes(k))) fail('work_rejected');
        if (!archived.item) fail('already_archived');
        item = JSON.parse(archived.item);
        break;
      }
      if (cmd.op === 'enqueue' && state.archived >= MAX_ARCHIVE &&
          !ledgerItems(state.ledger).some(row => row.id === cmd.id)) fail('archive_limit');
      try {
        item = applyLedger(state.ledger, cmd, state.epoch, now);
      } catch {
        fail('work_rejected');
      }
      if (['hold', 'cancel', 'resolve'].includes(cmd.op)) audit(cmd.op);
      break;
    }
    case 'pause':
      admin();
      if (state.paused) fail('paused');
      state.paused = true;
      changeEpoch();
      audit('paused');
      break;
    case 'resume':
      admin();
      if (!state.paused) fail('not_paused');
      state.paused = false;
      // Invalidate previously signed management requests. No execution until
      // a healthy worker acknowledges the current snapshot in a new beat.
      changeEpoch();
      audit('resumed');
      break;
    case 'policy':
      admin();
      state.returnMode = body.returnMode;
      if (body.returnMode === 'manual' && state.drain?.automatic) state.drain = null;
      audit('policy_changed');
      break;
    case 'transfer': {
      admin();
      const next = state.devices.find(d => d.id === body.targetId);
      if (!live() || !ready(next) || state.lease.deviceId === body.targetId) fail('target_unavailable');
      state.drain = { targetId: next.id, sessionId: next.session, automatic: false, catchUpUntil: now + leaseMs };
      audit('transfer_requested', next.id);
      break;
    }
    case 'release': {
      owner();
      current();
      const next = target();
      if (!ready(next) || next.session !== state.drain.sessionId) fail('target_unavailable');
      if (ledgerItems(state.ledger).some(row => row.status === 'dispatched')) fail('work_in_flight');
      audit('released');
      grant(next);
      break;
    }
    case 'revoke': {
      admin();
      const other = state.devices.find(d => d.id === body.targetId && !d.revoked);
      if (!other || other === controller) fail('cannot_revoke');
      other.revoked = true;
      other.ready = false;
      if (state.lease?.deviceId === other.id) changeEpoch();
      else if (state.drain?.targetId === other.id) state.drain = null;
      audit('revoked', other.id);
      break;
    }
    case 'retire':
      admin();
      current();
      if (!state.paused) fail('pause_required');
      if (ledgerItems(state.ledger).some(row => !['completed', 'cancelled'].includes(row.status))) fail('pending_work');
      state.retired = true;
      state.activated = false;
      changeEpoch();
      for (const d of state.devices.slice(1)) d.revoked = true;
      audit('retired');
      break;
    default:
      fail('invalid_request', 400);
  }
  return {
    assistantId: body.assistantId, deviceId, now, ownerId: live() ? state.lease.deviceId : null,
    epoch: state.epoch, expiresAt: live() ? state.lease.expiresAt : 0, active: own(),
    activated: state.activated, paused: state.paused, retired: state.retired, returnMode: state.returnMode,
    drainingTo: live() ? state.drain?.targetId ?? null : null,
    devices: state.devices.map(d => ({
      id: d.id, name: d.name, priority: d.priority, lastSeenAt: d.lastSeenAt, ready: ready(d), revoked: d.revoked
    })),
    revision: state.revision, snapshot: state.snapshot, items: ledgerItems(state.ledger), events: state.events,
    ...(item && { item })
  };
}
