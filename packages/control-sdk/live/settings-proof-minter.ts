import { createHmac, randomBytes } from 'node:crypto';

/**
 * Test-only minter for the `x-zcc-ui-settings-proof` header (zana#772).
 *
 * Mirrors `signUiSettings` in apps/server/src/http/ui-send-proof.ts. Production gains no surface: the
 * server still verifies the HMAC with the credential Electron main holds. This module only works
 * when the OPERATOR launched the live app with a known `ZCC_PRODUCT_SERVER_CREDENTIAL` (>= 32 chars;
 * Electron main honours it, see ensureProductServerCredential in apps/desktop/src/host.ts) and exports
 * the same value to the harness shell. Without it, the secret exists only in app memory and the
 * transition tests warn-skip. The secret is never logged or put in error messages.
 */
export const LIVE_SECRET_ENVS = ['ZCC_LIVE_PRODUCT_SERVER_CREDENTIAL', 'ZCC_PRODUCT_SERVER_CREDENTIAL'] as const;
const SETTINGS_PROOF_DOMAIN = 'zcc.thread-settings.v1';
const MIN_SECRET_LENGTH = 32;

export function readLiveSigningSecret(env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const name of LIVE_SECRET_ENVS) {
    const value = env[name]?.trim();
    if (value && value.length >= MIN_SECRET_LENGTH) return value;
  }
  return undefined;
}

export function mintSettingsProof(secret: string, threadId: string, targetMode: string, now = Date.now()): string {
  if (secret.length < MIN_SECRET_LENGTH) throw new Error('Invalid desktop UI signing secret');
  const stamp = String(now);
  const nonce = randomBytes(16).toString('hex');
  const mac = createHmac('sha256', secret)
    .update(JSON.stringify([SETTINGS_PROOF_DOMAIN, threadId, targetMode, stamp, nonce]))
    .digest('hex');
  return `${stamp}.${nonce}.${mac}`;
}

export function envSettingsProofMinter(
  env: NodeJS.ProcessEnv = process.env
): ((threadId: string, mode: string) => string) | undefined {
  const secret = readLiveSigningSecret(env);
  return secret ? (threadId, mode) => mintSettingsProof(secret, threadId, mode) : undefined;
}
