import { describe, expect, it } from 'vitest';
import { createUiSettingsVerifier } from '../../../apps/server/src/http/ui-send-proof.js';
import { loadSettingsProofMinter } from './harness-mode-reasoning-helpers.js';
import { envSettingsProofMinter, mintSettingsProof, readLiveSigningSecret } from './settings-proof-minter.js';

const SECRET = 'a'.repeat(32);

describe('settings proof minter', () => {
  it('mints a proof the server verifier accepts, once', () => {
    const verify = createUiSettingsVerifier(SECRET);
    const proof = mintSettingsProof(SECRET, 't1', 'full');
    expect(verify(proof, 't1', 'full')).toBe(true);
    expect(verify(proof, 't1', 'full')).toBe(false);
  });

  it('is rejected for another thread, another mode, or another secret', () => {
    const verify = createUiSettingsVerifier(SECRET);
    expect(verify(mintSettingsProof(SECRET, 't1', 'full'), 't2', 'full')).toBe(false);
    expect(verify(mintSettingsProof(SECRET, 't1', 'full'), 't1', 'auto')).toBe(false);
    expect(verify(mintSettingsProof('b'.repeat(32), 't1', 'full'), 't1', 'full')).toBe(false);
  });

  it('rejects an expired proof and a short secret', () => {
    const verify = createUiSettingsVerifier(SECRET);
    expect(verify(mintSettingsProof(SECRET, 't1', 'full', Date.now() - 60_000), 't1', 'full')).toBe(false);
    expect(() => mintSettingsProof('short', 't', 'full')).toThrow('Invalid desktop UI signing secret');
  });

  it('reads the secret from env, preferring the live-specific name, ignoring short values', () => {
    expect(readLiveSigningSecret({})).toBeUndefined();
    expect(readLiveSigningSecret({ ZCC_PRODUCT_SERVER_CREDENTIAL: 'short' })).toBeUndefined();
    expect(readLiveSigningSecret({ ZCC_PRODUCT_SERVER_CREDENTIAL: SECRET })).toBe(SECRET);
    expect(readLiveSigningSecret({
      ZCC_LIVE_PRODUCT_SERVER_CREDENTIAL: ` ${'c'.repeat(32)} `, ZCC_PRODUCT_SERVER_CREDENTIAL: SECRET
    })).toBe('c'.repeat(32));
  });

  it('envSettingsProofMinter is undefined without a secret and signs with it otherwise', () => {
    expect(envSettingsProofMinter({})).toBeUndefined();
    const mint = envSettingsProofMinter({ ZCC_PRODUCT_SERVER_CREDENTIAL: SECRET })!;
    expect(createUiSettingsVerifier(SECRET)(mint('t1', 'auto'), 't1', 'auto')).toBe(true);
  });

  it('loadSettingsProofMinter defaults to the env secret; the module override wins', async () => {
    const env = { ZCC_PRODUCT_SERVER_CREDENTIAL: SECRET };
    const mint = (await loadSettingsProofMinter(env))!;
    expect(createUiSettingsVerifier(SECRET)(await mint('t1', 'full'), 't1', 'full')).toBe(true);
    const override = await loadSettingsProofMinter(
      { ...env, ZCC_LIVE_SETTINGS_PROOF_MODULE: '/tmp/m.mjs' },
      async () => ({ default: () => 'custom' })
    );
    expect(await override?.('t', 'full')).toBe('custom');
  });
});
