import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const MAX_AGE_MS = 30_000;
const MAX_USED = 1024;
export type UiSendCaller = 'desktop-ui' | 'mobile-ui' | 'plugin-desktop';
export function desktopRpcDigest(method: string, args: unknown): string {
  return createHash('sha256').update(JSON.stringify([method, args ?? null])).digest('hex');
}

function signature(secret: string, threadId: string, itemId: string, stamp: string, nonce: string, caller: UiSendCaller): string {
  return createHmac('sha256', secret).update(JSON.stringify([threadId, itemId, stamp, nonce, caller])).digest('hex');
}

/** Trusted desktop/gateway code signs approval; renderer and agent sessions never receive the secret. */
export function signUiSend(secret: string, threadId: string, itemId: string, now = Date.now(), caller: UiSendCaller = 'desktop-ui'): string {
  const stamp = String(now);
  const nonce = randomBytes(16).toString('hex');
  return `${stamp}.${nonce}.${signature(secret, threadId, itemId, stamp, nonce, caller)}`;
}

export function createUiSendVerifier(secret: string) {
  if (secret.length < 32) throw new Error('Invalid desktop UI signing secret');
  const used = new Map<string, number>();
  return (proof: unknown, threadId: string, itemId: string, caller: UiSendCaller = 'desktop-ui'): boolean => {
    if (typeof proof !== 'string' || proof.length > 128) return false;
    const parts = /^(\d{13})\.([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(proof);
    if (!parts) return false;
    const [, stamp, nonce, mac] = parts;
    const now = Date.now();
    const age = now - Number(stamp);
    if (age < 0 || age > MAX_AGE_MS || used.has(proof)) return false;
    const expected = signature(secret, threadId, itemId, stamp, nonce, caller);
    if (!timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return false;
    // A proof is consumed before dispatch, including failures, to prevent retries of an override.
    for (const [key, expires] of used) if (expires <= now) used.delete(key);
    if (used.size >= MAX_USED) used.delete(used.keys().next().value!);
    used.set(proof, now + MAX_AGE_MS);
    return true;
  };
}

const SETTINGS_PROOF_DOMAIN = 'zcc.thread-settings.v1';
export const UI_SETTINGS_PROOF_HEADER = 'x-zcc-ui-settings-proof';

function settingsSignature(secret: string, threadId: string, targetMode: string, stamp: string, nonce: string): string {
  return createHmac('sha256', secret).update(JSON.stringify([SETTINGS_PROOF_DOMAIN, threadId, targetMode, stamp, nonce])).digest('hex');
}

/**
 * Trusted desktop code signs a permission-policy change. The MAC covers a domain tag, the thread id and
 * the TARGET mode, so a proof can neither be replayed for another thread or mode nor reused as a send proof.
 */
export function signUiSettings(secret: string, threadId: string, targetMode: string, now = Date.now()): string {
  const stamp = String(now);
  const nonce = randomBytes(16).toString('hex');
  return `${stamp}.${nonce}.${settingsSignature(secret, threadId, targetMode, stamp, nonce)}`;
}

export function createUiSettingsVerifier(secret: string) {
  if (secret.length < 32) throw new Error('Invalid desktop UI signing secret');
  const used = new Map<string, number>();
  return (proof: unknown, threadId: string, targetMode: string): boolean => {
    if (typeof proof !== 'string' || proof.length > 128) return false;
    const parts = /^(\d{13})\.([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(proof);
    if (!parts) return false;
    const [, stamp, nonce, mac] = parts;
    const now = Date.now();
    const age = now - Number(stamp);
    if (age < 0 || age > MAX_AGE_MS || used.has(proof)) return false;
    const expected = settingsSignature(secret, threadId, targetMode, stamp, nonce);
    if (!timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return false;
    // Consumed on first valid use, so a captured proof cannot be replayed for the same thread and mode.
    for (const [key, expires] of used) if (expires <= now) used.delete(key);
    if (used.size >= MAX_USED) used.delete(used.keys().next().value!);
    used.set(proof, now + MAX_AGE_MS);
    return true;
  };
}
