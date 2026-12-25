import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { probeCodexVoiceStatus } from './codex-voice-status.js';

function codexHome(opts: { config?: string; auth?: string } = {}): string {
  const home = mkdtempSync(join(tmpdir(), 'voice-status-'));
  const dir = join(home, '.codex');
  mkdirSync(dir, { recursive: true });
  if (opts.config !== undefined) writeFileSync(join(dir, 'config.toml'), opts.config);
  if (opts.auth !== undefined) writeFileSync(join(dir, 'auth.json'), opts.auth);
  return home;
}

const probe = (homeDir: string, env: NodeJS.ProcessEnv = {}) => probeCodexVoiceStatus({ homeDir, env });

describe('probeCodexVoiceStatus', () => {
  it('is ready when the host has OPENAI_API_KEY, even with no Codex login', async () => {
    expect(await probe(codexHome(), { OPENAI_API_KEY: ' sk-x ' })).toEqual({ state: 'ready' });
  });

  it('ignores a blank OPENAI_API_KEY', async () => {
    expect(await probe(codexHome(), { OPENAI_API_KEY: '  ' })).toEqual({ state: 'missing' });
  });

  it('file mode: ready with auth.json, missing without or when invalid', async () => {
    expect(await probe(codexHome({ auth: '{"auth_mode":"chatgpt"}' }))).toEqual({ state: 'ready' });
    expect(await probe(codexHome())).toEqual({ state: 'missing' });
    expect(await probe(codexHome({ auth: 'not json' }))).toEqual({ state: 'missing' });
  });

  it('auto mode: ready with auth.json, otherwise unverified (may be in the keyring)', async () => {
    const config = 'cli_auth_credentials_store = "auto"\n';
    expect(await probe(codexHome({ config, auth: '{}' }))).toEqual({ state: 'ready' });
    expect(await probe(codexHome({ config }))).toEqual({ state: 'unverified' });
  });

  it('keyring mode is unverified and never reads auth.json state', async () => {
    const config = 'cli_auth_credentials_store = "keyring"\n';
    expect(await probe(codexHome({ config }))).toEqual({ state: 'unverified' });
  });

  it('ephemeral mode and invalid config are missing', async () => {
    expect(await probe(codexHome({ config: 'cli_auth_credentials_store = "ephemeral"\n', auth: '{}' }))).toEqual({ state: 'missing' });
    expect(await probe(codexHome({ config: 'cli_auth_credentials_store = "bogus"\n' }))).toEqual({ state: 'missing' });
    expect(await probe(codexHome({ config: '= broken toml' }))).toEqual({ state: 'missing' });
  });

  it('login-only status ignores OPENAI_API_KEY', async () => {
    const env = { OPENAI_API_KEY: 'sk-x' };
    expect(await probeCodexVoiceStatus({ homeDir: codexHome(), env }, 'login')).toEqual({ state: 'missing' });
  });

  it.each([
    ['an empty object', {}, false],
    ['a token without an account', { auth_mode: 'chatgpt', tokens: { access_token: 'opaque' } }, false],
    ['an API key login without its key', { auth_mode: 'apikey' }, false],
    ['a ChatGPT login', { auth_mode: 'chatgpt', tokens: { access_token: 'opaque', account_id: 'acct_1' } }, true],
    ['an API key login', { auth_mode: 'apikey', OPENAI_API_KEY: 'fixture' }, true]
  ])('login-only status checks that the file holds a complete login: %s', async (_name, saved, usable) => {
    const readKeyring = vi.fn(async () => null);
    const status = (config?: string) => probeCodexVoiceStatus(
      { homeDir: codexHome({ auth: JSON.stringify(saved), ...(config ? { config } : {}) }), env: {}, readKeyring }, 'login');
    expect(await status()).toEqual({ state: usable ? 'ready' : 'missing' });
    // In auto mode the login may still be in the keyring, which this check never opens.
    expect(await status('cli_auth_credentials_store = "auto"\n')).toEqual({ state: usable ? 'ready' : 'unverified' });
    expect(readKeyring).not.toHaveBeenCalled();
  });
});
