import { createHash } from 'node:crypto';
import { ThreadCreateError } from './thread-create.js';

type Receipt = { digest: string; done: Promise<void>; expires: number };
const receipts = new WeakMap<object, Map<string, Receipt>>();

// Keep only a fingerprint and acknowledgement, never a prompt or thread snapshot.
export async function acceptSendOnce(
  db: object, thread: string, caller: readonly unknown[], key: unknown, payload: unknown,
  send: () => Promise<unknown>
): Promise<void> {
  if (key === undefined) { await send(); return; }
  if (typeof key !== 'string' || !/^[\w.:-]{1,128}$/u.test(key)) {
    throw new ThreadCreateError(400, 'invalid_key', 'Invalid send idempotency key');
  }
  let cache = receipts.get(db);
  if (!cache) { cache = new Map(); receipts.set(db, cache); }
  const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const id = hash([thread, caller, key]);
  const digest = hash(payload);
  const previous = cache.get(id);
  if (previous && previous.expires > Date.now()) {
    if (previous.digest !== digest) throw new ThreadCreateError(409, 'key_conflict', 'Send key already used for different input');
    return previous.done;
  }
  if (cache.size >= 4096) {
    for (const [k, entry] of cache) if (entry.expires <= Date.now()) cache.delete(k);
    if (cache.size >= 4096) throw new ThreadCreateError(429, 'send_busy', 'Too many recent sends. Retry shortly.');
  }
  const entry: Receipt = { digest, done: Promise.resolve().then(send).then(() => {}), expires: Infinity };
  cache.set(id, entry);
  try {
    await entry.done;
    entry.expires = Date.now() + 60_000;
  } catch (error) {
    cache.delete(id);
    throw error;
  }
}
