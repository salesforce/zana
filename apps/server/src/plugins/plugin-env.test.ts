import { describe, expect, it } from 'vitest';
import { PLUGIN_ENV_DENYLIST, pluginChildEnv, pluginWorkerEnv } from './plugin-env.js';

const secrets = {
  ZCC_HOST_ENROLL_TOKEN: 'enroll-token-0123456789abcdef',
  ZCC_PRODUCT_SERVER_CREDENTIAL: 'ui-credential',
  ZCC_SESSION_ID: 's1',
  ZCC_SESSION_TOKEN: 'session-credential',
  ZCC_PEER_STORAGE_BOOT_KEY: 'boot-key',
  ZCC_PEER_STORAGE_KEY_REASON: 'reason',
  ZCC_DEV_PEER_KEY_FILE: '/tmp/key',
  ZCC_E2E_PEER_BOOT_KEY_HEX: 'hex-key',
  ZCC_ASSET_TOKEN: 'asset-access-key',
  ZCC_LIVE_PRODUCT_SERVER_CREDENTIAL: 'live-credential'
};

describe('pluginWorkerEnv legacy mode', () => {
  it('keeps unlisted names but never the Zana credentials', () => {
    const env = pluginWorkerEnv({ HOME: '/h', FOO_URL: 'u', SSH_AUTH_SOCK: '/agent', ...secrets }, { legacy: true });
    expect(env).toEqual({ HOME: '/h', FOO_URL: 'u', SSH_AUTH_SOCK: '/agent' });
  });
  it('drops denied names regardless of casing and skips undefined values', () => {
    const env = pluginWorkerEnv({ zcc_host_enroll_token: 'x', Foo: 'bar', Gone: undefined }, { legacy: true });
    expect(env).toEqual({ Foo: 'bar' });
  });
  it('is off by default: unlisted names are withheld', () => {
    expect(pluginWorkerEnv({ FOO_URL: 'u' })).toEqual({});
    expect(pluginWorkerEnv({ FOO_URL: 'u' }, { legacy: false })).toEqual({});
  });
});

describe('pluginWorkerEnv', () => {
  it('passes only allowlisted names through, with values unchanged', () => {
    const env = pluginWorkerEnv({
      HOME: '/home/u', PATH: '/usr/bin', LANG: 'en_US.UTF-8', LC_ALL: 'C', XDG_CONFIG_HOME: '/x', TMPDIR: '/tmp',
      HTTPS_PROXY: 'http://proxy', https_proxy: 'http://proxy', NODE_EXTRA_CA_CERTS: '/ca.pem', ZCC_DATA_DIR: '/data',
      ...secrets,
      AWS_SECRET_ACCESS_KEY: 'aws', GITHUB_TOKEN: 'gh', SSH_AUTH_SOCK: '/agent', ANTHROPIC_API_KEY: 'k', NODE_OPTIONS: '--inspect'
    });
    expect(env).toEqual({
      HOME: '/home/u', PATH: '/usr/bin', LANG: 'en_US.UTF-8', LC_ALL: 'C', XDG_CONFIG_HOME: '/x', TMPDIR: '/tmp',
      HTTPS_PROXY: 'http://proxy', https_proxy: 'http://proxy', NODE_EXTRA_CA_CERTS: '/ca.pem', ZCC_DATA_DIR: '/data'
    });
  });

  it('matches names case-insensitively and keeps the original casing (Windows)', () => {
    expect(pluginWorkerEnv({ Path: 'C:\\Windows', SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\PF', 'ProgramFiles(x86)': 'C:\\PF86', Temp: 'C:\\T', Secret: 'no' }))
      .toEqual({ Path: 'C:\\Windows', SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\PF', 'ProgramFiles(x86)': 'C:\\PF86', Temp: 'C:\\T' });
  });

  it('never passes a denied credential, whatever its casing', () => {
    const env = pluginWorkerEnv({ zcc_host_enroll_token: 'x'.repeat(32), Zcc_Session_Token: 't', HOME: '/h' });
    expect(env).toEqual({ HOME: '/h' });
  });

  it('skips undefined values and does not read process.env when a source is given', () => {
    expect(pluginWorkerEnv({ HOME: undefined })).toEqual({});
    expect(pluginWorkerEnv({})).toEqual({});
  });

  it('defaults to the live process environment', () => {
    const before = process.env.ZCC_HOST_ENROLL_TOKEN;
    process.env.ZCC_HOST_ENROLL_TOKEN = 'e'.repeat(32);
    try { expect(Object.keys(pluginWorkerEnv())).not.toContain('ZCC_HOST_ENROLL_TOKEN'); }
    finally { if (before === undefined) delete process.env.ZCC_HOST_ENROLL_TOKEN; else process.env.ZCC_HOST_ENROLL_TOKEN = before; }
  });
});

describe('pluginChildEnv', () => {
  it('keeps tool-specific variables and drops every denied credential', () => {
    const env = pluginChildEnv({ PATH: '/bin', SSH_AUTH_SOCK: '/agent', GIT_ASKPASS: 'x', npm_config_registry: 'r', ...secrets, undefinedOne: undefined });
    expect(env).toEqual({ PATH: '/bin', SSH_AUTH_SOCK: '/agent', GIT_ASKPASS: 'x', npm_config_registry: 'r' });
  });
  it('drops denied names case-insensitively', () => {
    expect(pluginChildEnv({ zcc_session_token: 't', Path: 'p' })).toEqual({ Path: 'p' });
  });
  it('lists the enroll token in the denylist', () => {
    expect(PLUGIN_ENV_DENYLIST).toContain('ZCC_HOST_ENROLL_TOKEN');
  });
});
