// Super Zana continuity ledger: a pure, JSON-serializable work and receipt state machine.
// It runs inside the coordinator's serialized transaction; the caller authenticates the
// device, checks the owner lease and supplies a trusted epoch and millisecond time.

const MAX_ITEMS = 256;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_BLOB = 65536;
const MAX_RECEIPT = 1024;
const MAX_REASON = 200;
// Room reserved per open item so its settlement (receipt, result, reason, epoch, time) always fits.
const SETTLE_RESERVE = MAX_BLOB + MAX_RECEIPT + MAX_REASON + 256;

const HEX64 = /^[0-9a-f]{64}$/;
const PLAIN_TEXT = /^[^\p{C}]+$/u;
const KINDS = new Set(['assignment', 'routine', 'reminder', 'message', 'event', 'effect', 'job']);
const STATUSES = new Set(['queued', 'claimed', 'dispatched', 'review', 'completed', 'cancelled']);
const OPEN = new Set(['queued', 'claimed', 'dispatched', 'review']);
const RECORD_KEYS = new Set(['id', 'kind', 'digest', 'payload', 'status', 'createdAt', 'updatedAt', 'epoch', 'receipt', 'result', 'reason']);
const COMMAND_KEYS = {
  enqueue: ['op', 'id', 'kind', 'digest', 'payload'],
  claim: ['op', 'id'],
  dispatch: ['op', 'id'],
  complete: ['op', 'id', 'receipt', 'result'],
  hold: ['op', 'id', 'reason'],
  resolve: ['op', 'id', 'receipt', 'result'],
  cancel: ['op', 'id'],
  recover: ['op', 'id']
};

const encoder = new TextEncoder();
const bytes = (value) => encoder.encode(JSON.stringify(value)).length;
const fail = (message) => { throw new Error(message); };

function isPlain(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOnlyKeys(value, allowed) {
  return Reflect.ownKeys(value).every((key) => typeof key === 'string' && allowed.has(key));
}

// Limits apply to the JSON-serialized UTF-8 form without the surrounding quotes.
const boundedString = (value, max) => typeof value === 'string' && value.length > 0 && bytes(value) - 2 <= max;
const isBlob = (value) => boundedString(value, MAX_BLOB);
const isReceipt = (value) => boundedString(value, MAX_RECEIPT);
const isReason = (value) => boundedString(value, MAX_REASON) && PLAIN_TEXT.test(value);
const isTime = (value) => Number.isSafeInteger(value) && value >= 0;
const isEpoch = (value) => Number.isSafeInteger(value) && value > 0;

function validRecord(record, ledgerEpoch) {
  if (!isPlain(record) || !hasOnlyKeys(record, RECORD_KEYS)) return false;
  const { id, kind, digest, payload, status, createdAt, updatedAt, epoch, receipt, result, reason } = record;
  if (typeof id !== 'string' || !HEX64.test(id) || typeof digest !== 'string' || !HEX64.test(digest)) return false;
  if (!KINDS.has(kind) || !isBlob(payload) || !STATUSES.has(status)) return false;
  if (!isTime(createdAt) || !isTime(updatedAt)) return false;
  const has = (key) => Object.hasOwn(record, key);
  if (has('epoch') && !(isEpoch(epoch) && epoch <= ledgerEpoch)) return false;
  if (has('receipt') && !isReceipt(receipt)) return false;
  if (has('result') && !isBlob(result)) return false;
  if (has('reason') && !isReason(reason)) return false;
  if (has('receipt') !== has('result')) return false;
  switch (status) {
    case 'queued': return !has('epoch') && !has('receipt') && !has('reason');
    case 'claimed':
    case 'dispatched': return has('epoch') && !has('receipt') && !has('reason');
    case 'review': return has('epoch') && !has('receipt');
    case 'completed': return has('epoch') && has('receipt');
    default: return !has('receipt'); // cancelled
  }
}

function assertLedger(ledger) {
  if (!isPlain(ledger) || !hasOnlyKeys(ledger, new Set(['v', 'epoch', 'items']))) fail('Invalid ledger');
  const { v, epoch, items } = ledger;
  if (v !== 1 || !isTime(epoch) || !Array.isArray(items) || items.length > MAX_ITEMS) fail('Invalid ledger');
  const ids = new Set();
  for (const record of items) {
    if (!validRecord(record, epoch) || ids.has(record.id)) fail('Invalid ledger');
    ids.add(record.id);
  }
}

function assertCommand(command) {
  if (!isPlain(command) || typeof command.op !== 'string' || !Object.hasOwn(COMMAND_KEYS, command.op)) fail('Invalid command');
  const keys = COMMAND_KEYS[command.op];
  const own = Reflect.ownKeys(command);
  if (own.length !== keys.length || !keys.every((key) => Object.hasOwn(command, key))) fail('Invalid command');
  const { id, kind, digest, payload, receipt, result, reason } = command;
  if (typeof id !== 'string' || !HEX64.test(id)) fail('Invalid command');
  if (command.op === 'enqueue' && !(KINDS.has(kind) && typeof digest === 'string' && HEX64.test(digest) && isBlob(payload))) fail('Invalid command');
  if (keys.includes('receipt') && !(isReceipt(receipt) && isBlob(result))) fail('Invalid command');
  if (command.op === 'hold' && !isReason(reason)) fail('Invalid command');
}

function publicItem(record) {
  const item = {};
  for (const key of RECORD_KEYS) if (Object.hasOwn(record, key)) item[key] = record[key];
  return item;
}

export function createLedger() {
  return { v: 1, epoch: 0, items: [] };
}

export function ledgerItems(ledger) {
  assertLedger(ledger);
  return ledger.items.slice().reverse().map(publicItem);
}

export function applyLedger(ledger, command, epoch, now) {
  assertLedger(ledger);
  if (!isEpoch(epoch) || !isTime(now)) fail('Invalid command');
  assertCommand(command);
  if (epoch < ledger.epoch) fail('Stale epoch');

  const { op, id } = command;
  const record = ledger.items.find((entry) => entry.id === id);

  if (op === 'enqueue') {
    if (record) {
      if (record.kind !== command.kind || record.digest !== command.digest) fail('Conflict');
      ledger.epoch = epoch;
      return publicItem(record);
    }
    if (ledger.items.length >= MAX_ITEMS) fail('Ledger full');
    const fresh = { id, kind: command.kind, digest: command.digest, payload: command.payload, status: 'queued', createdAt: now, updatedAt: now };
    const items = [...ledger.items, fresh];
    const open = items.filter((entry) => OPEN.has(entry.status)).length;
    if (bytes({ ...ledger, epoch, items }) + open * SETTLE_RESERVE > MAX_BYTES) fail('Ledger full');
    ledger.items.push(fresh);
    ledger.epoch = epoch;
    return publicItem(fresh);
  }

  if (!record) fail('Unknown work');
  const { status } = record;
  const owned = record.epoch === epoch;
  let change;
  switch (op) {
    case 'claim':
      if (status === 'queued') change = { status: 'claimed', epoch };
      break;
    case 'dispatch':
      if (status === 'claimed' && owned) change = { status: 'dispatched' };
      break;
    case 'complete':
      if (status === 'dispatched' && owned) change = { status: 'completed', receipt: command.receipt, result: command.result };
      break;
    case 'hold':
      if (status === 'dispatched' && owned) change = { status: 'review', reason: command.reason };
      break;
    case 'resolve':
      if (status === 'review') change = { status: 'completed', receipt: command.receipt, result: command.result, epoch };
      break;
    case 'cancel':
      if (status === 'queued' || status === 'review') change = { status: 'cancelled' };
      break;
    default: // recover
      if ((status === 'claimed' || status === 'dispatched') && record.epoch < epoch) {
        change = status === 'claimed' ? { status: 'queued' } : { status: 'review', epoch };
      } else if (status !== 'claimed' && status !== 'dispatched') {
        ledger.epoch = epoch;
        return publicItem(record);
      }
  }
  if (!change) fail('Transition not allowed');
  if (op === 'recover' && change.status === 'queued') delete record.epoch;
  Object.assign(record, change, { updatedAt: now });
  ledger.epoch = epoch;
  return publicItem(record);
}

/** The SQL transaction has durably archived the corresponding consumed IDs.
 * Never remove in-flight records, accept unknown identities or reset the epoch. */
export function pruneLedger(ledger, ids) {
  assertLedger(ledger);
  if (!Array.isArray(ids) || ids.length > MAX_ITEMS) fail('Invalid archive');
  const selected = new Set(ids);
  const kept = ledger.items.filter(record => {
    if (!selected.has(record.id)) return true;
    if (OPEN.has(record.status)) fail('Unsettled work');
    return false;
  });
  if (ledger.items.length - kept.length !== ids.length) fail('Invalid archive');
  ledger.items = kept;
}
