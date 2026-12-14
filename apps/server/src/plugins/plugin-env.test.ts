import { describe, expect, it } from 'vitest';
import { PLUGIN_ENV_DENYLIST, legacyServerEnv, parseDeclaredEnvNames, pluginChildEnv, pluginWorkerEnv } from './plugin-env.js';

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
    const env = pluginChildEnv({ 'npm_config_//registry.example/:_authToken': 't', NPM_CONFIG_PASSWORD: 'p', GIT_CONFIG_GLOBAL: '/g', GIT_HTTP_PASSWORD: 'x', PNPM_HOME: '/p' });
    expect(env).toEqual({ GIT_CONFIG_GLOBAL: '/g', PNPM_HOME: '/p' });
  });
  it('passes git tokens only to git source commands', () => {
    const source = { PATH: '/bin', NPM_TOKEN: 'n', NODE_AUTH_TOKEN: 'a', GH_TOKEN: 'g', GITHUB_TOKEN: 'h', GITLAB_TOKEN: 'l', 'npm_config_//r/:_authToken': 't', AWS_SECRET_ACCESS_KEY: 'a', ...secrets };
    expect(pluginChildEnv(source, { gitCredentials: true })).toEqual({ PATH: '/bin', GH_TOKEN: 'g', GITHUB_TOKEN: 'h', GITLAB_TOKEN: 'l' });
    expect(pluginChildEnv(source)).toEqual({ PATH: '/bin' });
  });
  it('keeps non-secret tool settings whose names contain AUTH or CREDENTIAL', () => {
    const source = { GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'e', GIT_AUTHOR_DATE: 'd', GIT_COMMITTER_NAME: 'c', GCM_CREDENTIAL_STORE: 'plaintext', GCM_AUTHORITY: 'x', NPM_CONFIG_AUTH_TYPE: 'legacy', GCM_CREDENTIAL_CACHE_OPTIONS: '--timeout 60' };
    expect(pluginChildEnv(source)).toEqual(source);
  });
  it('holds git config injection variables back from plugin-chosen commands', () => {
    const source = { PATH: '/bin', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.extraHeader', GIT_CONFIG_VALUE_0: 'Authorization: Bearer x', GIT_CONFIG_PARAMETERS: "'http.extraheader=Authorization: x'", GIT_CONFIG_NOSYSTEM: '1' };
    expect(pluginChildEnv(source)).toEqual({ PATH: '/bin', GIT_CONFIG_NOSYSTEM: '1' });
    expect(pluginChildEnv(source, { gitCredentials: true })).toEqual(source);
    expect(pluginChildEnv(source, { registry: true })).toEqual({ PATH: '/bin', GIT_CONFIG_NOSYSTEM: '1' });
  });
  it('strips proxy passwords except for Zana source commands', () => {
    const source = { HTTP_PROXY: 'http://user:pw@proxy:3128', HTTPS_PROXY: 'https://u:p@h/', ALL_PROXY: 'socks5://p:3', NO_PROXY: 'a.b' };
    expect(pluginChildEnv(source)).toEqual({ HTTP_PROXY: 'http://proxy:3128', HTTPS_PROXY: 'https://h/', ALL_PROXY: 'socks5://p:3', NO_PROXY: 'a.b' });
    expect(pluginChildEnv(source, { gitCredentials: true }).HTTP_PROXY).toBe('http://user:pw@proxy:3128');
    expect(pluginChildEnv(source, { registry: true }).HTTPS_PROXY).toBe('https://u:p@h/');
  });
  it('strips proxy passwords from scheme-less values', () => {
    const source = { HTTP_PROXY: 'user:pw@proxy.example:8080', ALL_PROXY: 'proxy.example:8080' };
    expect(pluginChildEnv(source)).toEqual({ HTTP_PROXY: 'proxy.example:8080', ALL_PROXY: 'proxy.example:8080' });
    expect(pluginChildEnv(source, { gitCredentials: true }).HTTP_PROXY).toBe('user:pw@proxy.example:8080');
  });
  it('legacy mode returns the server env minus the denylist', () => {
    const source = { FOO: 'bar', NPM_TOKEN: 'n', ...secrets };
    expect(pluginChildEnv(source, { legacy: true })).toEqual({ FOO: 'bar', NPM_TOKEN: 'n' });
    expect(legacyServerEnv({ A: 'b', zcc_session_token: 't', U: undefined })).toEqual({ A: 'b' });
  });
  it('passes registry credentials only in registry mode', () => {
    const source = { PATH: '/bin', NPM_TOKEN: 'n', NODE_AUTH_TOKEN: 'a', GH_TOKEN: 'g', NPM_CONFIG_REGISTRY: 'r', NPM_CONFIG__AUTH: 'x', PNPM_HOME: '/p', PNPM_AUTH_TOKEN: 'y', ...secrets };
    expect(pluginChildEnv(source, { registry: true })).toEqual({ PATH: '/bin', NPM_TOKEN: 'n', NODE_AUTH_TOKEN: 'a', NPM_CONFIG_REGISTRY: 'r', NPM_CONFIG__AUTH: 'x', PNPM_HOME: '/p', PNPM_AUTH_TOKEN: 'y' });
    expect(pluginChildEnv(source)).toEqual({ PATH: '/bin', NPM_CONFIG_REGISTRY: 'r', PNPM_HOME: '/p' });
  });
  it('drops denied names case-insensitively and keeps Windows casing', () => {
    expect(pluginChildEnv({ zcc_session_token: 't', Path: 'p', SystemRoot: 'C:\\Windows' }, { gitCredentials: true })).toEqual({ Path: 'p', SystemRoot: 'C:\\Windows' });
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

describe('declared worker env (bundled plugins)', () => {
  it('adds exactly the declared names, case-insensitively, and nothing else', () => {
    const env = pluginWorkerEnv({ HOME: '/h', GH_TOKEN: 't', gh_host: 'ghe', GITHUB_TOKEN: 'x', OTHER: 'o' }, { declared: ['GH_TOKEN', 'GH_HOST'] });
    expect(env).toEqual({ HOME: '/h', GH_TOKEN: 't', gh_host: 'ghe' });
  });
  it('never lifts the Zana credential denylist, even if declared', () => {
    expect(pluginWorkerEnv({ ZCC_HOST_ENROLL_TOKEN: 'e'.repeat(32), HOME: '/h' }, { declared: ['ZCC_HOST_ENROLL_TOKEN'] })).toEqual({ HOME: '/h' });
  });
  it('withholds declared names by default', () => {
    expect(pluginWorkerEnv({ GH_TOKEN: 't' })).toEqual({});
  });
  it('parses only well-formed, non-denied, unique names and caps the count', () => {
    expect(parseDeclaredEnvNames({ serverEnv: ['GH_TOKEN', 'GH_TOKEN', 'bad name', '1X', 7, 'ZCC_SESSION_TOKEN', 'zcc_asset_token', 'OK_2'] })).toEqual(['GH_TOKEN', 'OK_2']);
    expect(parseDeclaredEnvNames({ serverEnv: Array.from({ length: 50 }, (_, i) => `V${i}`) })).toHaveLength(32);
    for (const extra of [undefined, null, 'x', {}, { serverEnv: 'GH_TOKEN' }]) expect(parseDeclaredEnvNames(extra)).toEqual([]);
  });
});
