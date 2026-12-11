/**
 * Environment handed to plugin code.
 *
 * Plugins are full-trust, in-process code and are not meant to receive host-daemon tokens. Until a sandbox exists the
 * main control is review before merge; this module only narrows what the server environment hands to them. It is
 * reduced exposure, not a boundary: same-user plugin code can still read files the user can read.
 *
 * - The plugin worker thread gets an explicit allowlist, never the server environment. The one exception is the
 *   user's opt-in `pluginLegacyEnv` setting (Settings > Experimental): third-party workers then get the server
 *   environment minus the denylist, the behavior before the allowlist. It is a temporary escape hatch for plugins that
 *   read variables the allowlist withholds, and it never lifts the denylist.
 * - Child processes started for plugins (`api.process.spawn`, plugin source commands) get the same allowlist plus
 *   tool variables (ssh agent, git, npm, proxy) and tool-family prefixes with credential-looking names removed. Source
 *   commands, which Zana chooses, may also receive registry and git tokens. A denylist of Zana credentials wins.
 *
 * Names match case-insensitively on every platform: Windows environment names are case-insensitive and the original
 * key casing is kept. Keep the allowlist generic; it must not name a specific plugin.
 */

const WORKER_ENV_ALLOWLIST = new Set([
  // Identity and locations
  'HOME', 'USERPROFILE', 'USER', 'USERNAME', 'LOGNAME', 'SHELL', 'HOMEDRIVE', 'HOMEPATH',
  'PATH', 'TMPDIR', 'TMP', 'TEMP', 'TZ', 'LANG', 'LANGUAGE', 'TERM', 'NODE_ENV',
  // Windows system locations and shells
  'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'COMSPEC', 'PATHEXT', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA',
  'COMPUTERNAME', 'OS',
  // Network and TLS configuration
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  // Non-secret Zana locations
  'ZCC_DATA_DIR', 'ZCC_CENTER_DIR', 'ZCC_SERVER_URL', 'ZCC_EXTENSIONS_DIR', 'ZCC_CLAUDE_HOME',
  'ZCC_BUNDLED_PLUGINS_DIR', 'ZCC_BUNDLED_EXTENSIONS_DIR'
]);
const WORKER_ENV_PREFIXES = ['LC_', 'XDG_', 'PROGRAMFILES'];

/**
 * Zana credentials that must never reach plugin-visible environments. The host enroll token and session credentials
 * authorize host-daemon and control-plane calls; the asset token is a Project access key; the product server
 * credential and peer keys are server secrets. The list is name-based: add any new credential variable here.
 */
export const PLUGIN_ENV_DENYLIST: readonly string[] = [
  'ZCC_HOST_ENROLL_TOKEN',
  'ZCC_PRODUCT_SERVER_CREDENTIAL',
  'ZCC_SESSION_ID',
  'ZCC_SESSION_TOKEN',
  'ZCC_PEER_STORAGE_BOOT_KEY',
  'ZCC_PEER_STORAGE_KEY_REASON',
  'ZCC_DEV_PEER_KEY_FILE',
  'ZCC_E2E_PEER_BOOT_KEY_HEX',
  'ZCC_ASSET_TOKEN',
  'ZCC_LIVE_PRODUCT_SERVER_CREDENTIAL'
];
const DENY = new Set(PLUGIN_ENV_DENYLIST);

type EnvSource = Readonly<Record<string, string | undefined>>;

/** Explicit allowlisted environment for the plugin worker thread, or the legacy server-minus-denylist one on opt-in. */
export function pluginWorkerEnv(source: EnvSource = process.env, options: { legacy?: boolean } = {}): Record<string, string> {
  if (options.legacy) return pluginChildEnv(source) as Record<string, string>;
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value !== 'string') continue;
    const upper = key.toUpperCase();
    if (DENY.has(upper)) continue;
    if (WORKER_ENV_ALLOWLIST.has(upper) || WORKER_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))) env[key] = value;
  }
  return env;
}

/**
 * Names child tools need beyond the worker allowlist. Exact names are exempt from the secret-name filter
 * (`SSH_AUTH_SOCK` matches it but is an agent socket, not a stored secret).
 */
const CHILD_ENV_EXTRA = new Set([
  'SSH_AUTH_SOCK', 'SSH_ASKPASS', 'SSH_ASKPASS_REQUIRE', 'NODE_OPTIONS', 'NODE_PATH', 'NODE_NO_WARNINGS',
  'EDITOR', 'VISUAL', 'PAGER', 'DISPLAY', 'WAYLAND_DISPLAY', 'CI', 'FORCE_COLOR', 'NO_COLOR', 'COLORTERM',
  'JAVA_HOME', 'GOPATH', 'GOROOT', 'CARGO_HOME', 'RUSTUP_HOME', 'PNPM_HOME', 'VOLTA_HOME', 'NVM_DIR', 'NVM_BIN',
  'ELECTRON_RUN_AS_NODE'
]);
/** Tool families named by prefix. Names that look like credentials are dropped from these (see `SECRET_NAME`). */
const CHILD_ENV_PREFIXES = ['GIT_', 'GCM_', 'NPM_CONFIG_', 'PNPM_', 'COREPACK_', 'NVM_', 'VOLTA_'];
/** A prefix match that looks like a credential. Only Zana's own source commands may receive these. */
const SECRET_NAME = /(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY|AUTH|PRIVATE_?KEY)/u;
/**
 * Credential variables Zana's own git/npm source commands may need for private registries and https remotes.
 * `api.process.spawn` never receives them: a plugin chooses that command, so it reads secrets through settings.
 */
const SOURCE_COMMAND_SECRETS = new Set([
  'NPM_TOKEN', 'NODE_AUTH_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN', 'GITLAB_TOKEN'
]);

export interface ChildEnvOptions {
  /** Pass registry and git credentials. Only for commands Zana itself chooses (plugin source commands). */
  sourceCommand?: boolean;
}

/**
 * Environment for a child process started on behalf of a plugin: the worker allowlist plus tool variables, never
 * the whole server environment. Zana credentials in the denylist are removed last, whatever else matched.
 */
export function pluginChildEnv(source: EnvSource = process.env, options: ChildEnvOptions = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value !== 'string') continue;
    const upper = key.toUpperCase();
    if (DENY.has(upper)) continue;
    const known = WORKER_ENV_ALLOWLIST.has(upper) || CHILD_ENV_EXTRA.has(upper) || WORKER_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix));
    if (known) { env[key] = value; continue; }
    if (!CHILD_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))) {
      if (options.sourceCommand && SOURCE_COMMAND_SECRETS.has(upper)) env[key] = value;
      continue;
    }
    if (!SECRET_NAME.test(upper) || (options.sourceCommand && SOURCE_COMMAND_SECRETS.has(upper))) env[key] = value;
  }
  return env;
}
