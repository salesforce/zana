/**
 * Environment handed to plugin code.
 *
 * Plugins are full-trust, in-process code and are not meant to receive host-daemon tokens. Until a sandbox exists the
 * main control is review before merge; this module only narrows what the server environment hands to them. It is
 * reduced exposure, not a boundary: same-user plugin code can still read files the user can read.
 *
 * - The plugin worker process gets an explicit allowlist, never the server environment.
 * - Child processes started for plugins (`api.process.spawn`, plugin source commands) need many tool-specific vars
 *   (ssh agent, git, npm, credential helpers), so they get the server environment minus a denylist of Zana credentials.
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

/** Explicit allowlisted environment for the plugin worker process. */
export function pluginWorkerEnv(source: EnvSource = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value !== 'string') continue;
    const upper = key.toUpperCase();
    if (DENY.has(upper)) continue;
    if (WORKER_ENV_ALLOWLIST.has(upper) || WORKER_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))) env[key] = value;
  }
  return env;
}

/** Server environment minus Zana credentials, for child processes started on behalf of a plugin. */
export function pluginChildEnv(source: EnvSource = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || DENY.has(key.toUpperCase())) continue;
    env[key] = value;
  }
  return env;
}
