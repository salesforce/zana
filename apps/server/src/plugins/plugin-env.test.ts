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
  const toolEnv = {
    PATH: '/bin', HOME: '/h', SSH_AUTH_SOCK: '/agent', GIT_ASKPASS: 'x', GIT_SSH_COMMAND: 'ssh -F c', GCM_INTERACTIVE: 'never',
    npm_config_registry: 'r', NPM_CONFIG_CACHE: '/c', PNPM_HOME: '/p', NODE_OPTIONS: '--max-old-space-size=1', NODE_PATH: '/n',
    HTTPS_PROXY: 'p', LC_ALL: 'C', XDG_CACHE_HOME: '/x'
  };
  it('keeps tool variables and drops every denied credential', () => {
    expect(pluginChildEnv({ ...toolEnv, ...secrets, undefinedOne: undefined })).toEqual(toolEnv);
  });
  it('drops variables outside the allowlist, including credentials with unlisted names', () => {
    const env = pluginChildEnv({ PATH: '/bin', AWS_SECRET_ACCESS_KEY: 'a', ANTHROPIC_API_KEY: 'k', SOME_VENDOR_PASSWORD: 'p', MY_CONFIG: 'v', GITHUB_TOKEN: 'gh', NPM_TOKEN: 'n' });
    expect(env).toEqual({ PATH: '/bin' });
  });
  it('drops credential-looking names even under an allowed tool prefix', () => {
    const env = pluginChildEnv({ 'npm_config_//registry.example/:_authToken': 't', NPM_CONFIG_PASSWORD: 'p', GIT_CONFIG_VALUE_0: 'v', GIT_HTTP_PASSWORD: 'x', PNPM_HOME: '/p' });
    expect(env).toEqual({ GIT_CONFIG_VALUE_0: 'v', PNPM_HOME: '/p' });
  });
  it('passes git tokens only to git source commands', () => {
    const source = { PATH: '/bin', NPM_TOKEN: 'n', NODE_AUTH_TOKEN: 'a', GH_TOKEN: 'g', GITHUB_TOKEN: 'h', GITLAB_TOKEN: 'l', 'npm_config_//r/:_authToken': 't', AWS_SECRET_ACCESS_KEY: 'a', ...secrets };
    expect(pluginChildEnv(source, { sourceCommand: true })).toEqual({ PATH: '/bin', GH_TOKEN: 'g', GITHUB_TOKEN: 'h', GITLAB_TOKEN: 'l' });
    expect(pluginChildEnv(source)).toEqual({ PATH: '/bin' });
  });
  it('passes registry credentials only in registry mode', () => {
    const source = { PATH: '/bin', NPM_TOKEN: 'n', NODE_AUTH_TOKEN: 'a', GH_TOKEN: 'g', NPM_CONFIG_REGISTRY: 'r', NPM_CONFIG__AUTH: 'x', PNPM_HOME: '/p', PNPM_AUTH_TOKEN: 'y', ...secrets };
    expect(pluginChildEnv(source, { registry: true })).toEqual({ PATH: '/bin', NPM_TOKEN: 'n', NODE_AUTH_TOKEN: 'a', NPM_CONFIG_REGISTRY: 'r', NPM_CONFIG__AUTH: 'x', PNPM_HOME: '/p', PNPM_AUTH_TOKEN: 'y' });
    expect(pluginChildEnv(source)).toEqual({ PATH: '/bin', NPM_CONFIG_REGISTRY: 'r', PNPM_HOME: '/p' });
  });
  it('drops denied names case-insensitively and keeps Windows casing', () => {
    expect(pluginChildEnv({ zcc_session_token: 't', Path: 'p', SystemRoot: 'C:\\Windows' }, { sourceCommand: true })).toEqual({ Path: 'p', SystemRoot: 'C:\\Windows' });
  });
  it('lists the enroll token in the denylist', () => {
    expect(PLUGIN_ENV_DENYLIST).toContain('ZCC_HOST_ENROLL_TOKEN');
  });
  it('defaults to the live process environment', () => {
    const before = process.env.AWS_SECRET_ACCESS_KEY;
    process.env.AWS_SECRET_ACCESS_KEY = 'x';
    try { expect(Object.keys(pluginChildEnv())).not.toContain('AWS_SECRET_ACCESS_KEY'); }
    finally { if (before === undefined) delete process.env.AWS_SECRET_ACCESS_KEY; else process.env.AWS_SECRET_ACCESS_KEY = before; }
  });
});
