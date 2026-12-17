/**
 * Environment handed to plugin code.
 *
 * Plugins are full-trust, in-process code and are not meant to receive host-daemon tokens. Until a sandbox exists the
 * main control is review before merge; this module only narrows what the server environment hands to them. It is
 * reduced exposure, not a boundary: same-user plugin code can still read files the user can read.
 *
 * - The plugin worker process gets an explicit allowlist, never the server environment. The one exception is the
 *   user's opt-in `pluginLegacyEnv` setting (Settings > Experimental): third-party workers then get the server
 *   environment minus the denylist, the behavior before the allowlist. It is a temporary escape hatch for plugins that
 *   read variables the allowlist withholds, and it never lifts the denylist.
 * - Child processes started for plugins (`api.process.spawn`, plugin source commands) get the same allowlist plus
 *   tool variables (ssh agent, git, npm, proxy) and tool-family prefixes with credential-looking names removed. Zana's own git
 *   source command may also receive git tokens, and its pnpm commands registry credentials. A denylist of Zana credentials wins.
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

/** The pre-allowlist environment: the whole server environment minus the Zana credential denylist. Opt-in only. */
export function legacyServerEnv(source: EnvSource): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === 'string' && !DENY.has(key.toUpperCase())) env[key] = value;
  }
  return env;
}

/**
 * Names a bundled plugin asks for in `zcc.extra.serverEnv`. Only well-formed names survive, at most 32, and the Zana
 * credential denylist is applied again when they are read, so a declaration can never lift it. The caller decides who
 * may declare: today only bundled plugins, which are reviewed in this repository. The stopgap for the declared-env
 * manifest field (`zcc.server.env`, issue #1157), which adds consent for user-added plugins.
 */
export function parseDeclaredEnvNames(extra: unknown): string[] {
  const raw = extra && typeof extra === 'object' ? (extra as { serverEnv?: unknown }).serverEnv : undefined;
  if (!Array.isArray(raw)) return [];
  const names: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/u.test(item) || DENY.has(item.toUpperCase()) || names.includes(item)) continue;
    names.push(item);
    if (names.length >= 32) break;
  }
  return names;
}

/**
 * Explicit allowlisted environment for the plugin worker process, or the legacy server-minus-denylist one on opt-in.
 * `declared` adds the exact names a bundled plugin declared; the denylist still wins.
 */
export function pluginWorkerEnv(source: EnvSource = process.env, options: { legacy?: boolean; declared?: readonly string[] } = {}): Record<string, string> {
  if (options.legacy) return legacyServerEnv(source);
  const declared = new Set((options.declared ?? []).map((name) => name.toUpperCase()));
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value !== 'string') continue;
    const upper = key.toUpperCase();
    if (DENY.has(upper)) continue;
    if (WORKER_ENV_ALLOWLIST.has(upper) || declared.has(upper) || WORKER_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))) env[key] = value;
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
const SECRET_NAME = /(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY|_AUTH(?:$|_|TOKEN)|PRIVATE_?KEY)/u;
/** Tool settings whose names trip `SECRET_NAME` but carry no secret (`GIT_AUTHOR_*` already does not match). */
const NON_SECRET_NAMES = new Set(['GCM_CREDENTIAL_STORE', 'GCM_CREDENTIAL_CACHE_OPTIONS', 'NPM_CONFIG_AUTH_TYPE']);
/** Git settings that can carry an auth header (`http.extraHeader=Authorization: ...`) in their values. */
const GIT_CONFIG_INJECTION = /^GIT_CONFIG_(?:KEY_|VALUE_|PARAMETERS$|COUNT$)/u;
const PROXY_NAMES = new Set(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']);
/** Remove `user:pass@` from a proxy value, with or without a scheme (curl accepts `user:pass@host:port`). */
function stripProxyCredentials(value: string): string {
  return value.replace(/^((?:[a-z][a-z0-9+.-]*:\/\/)?)[^/?#@]*@/iu, '$1');
}
/**
 * Git credentials Zana's own git commands may need for https remotes.
 * `api.process.spawn` never receives them: a plugin chooses that command, so it reads secrets through settings.
 */
const SOURCE_COMMAND_SECRETS = new Set(['GH_TOKEN', 'GITHUB_TOKEN', 'GITLAB_TOKEN']);
/** Registry credentials, for Zana's own package-manager commands so private registries keep working. */
const REGISTRY_SECRETS = new Set(['NPM_TOKEN', 'NODE_AUTH_TOKEN']);

export interface ChildEnvOptions {
  /** Pass git tokens, `GIT_CONFIG_*` values and proxy passwords. Only for the git commands Zana itself runs. */
  gitCredentials?: boolean;
  /** Pass registry credentials, including credential-looking `npm_config_*`/`pnpm_*` names. Zana's pnpm commands only. */
  registry?: boolean;
  /** Opt-in legacy mode (Settings > Experimental): the server env minus the denylist, as for the worker. */
  legacy?: boolean;
}

/**
 * Environment for a child process started on behalf of a plugin: the worker allowlist plus tool variables, never
 * the whole server environment. Zana credentials in the denylist are removed last, whatever else matched.
 */
export function pluginChildEnv(source: EnvSource = process.env, options: ChildEnvOptions = {}): NodeJS.ProcessEnv {
  if (options.legacy) return legacyServerEnv(source);
  const env: NodeJS.ProcessEnv = {};
  const zanaCommand = options.gitCredentials || options.registry;
  for (const [key, value] of Object.entries(source)) {
    if (typeof value !== 'string') continue;
    const upper = key.toUpperCase();
    if (DENY.has(upper)) continue;
    const admitted = (options.gitCredentials && SOURCE_COMMAND_SECRETS.has(upper)) || (options.registry && REGISTRY_SECRETS.has(upper));
    const known = WORKER_ENV_ALLOWLIST.has(upper) || CHILD_ENV_EXTRA.has(upper) || WORKER_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix));
    if (known || admitted) { env[key] = !zanaCommand && PROXY_NAMES.has(upper) ? stripProxyCredentials(value) : value; continue; }
    if (!CHILD_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))) continue;
    if (GIT_CONFIG_INJECTION.test(upper)) { if (options.gitCredentials) env[key] = value; continue; }
    if (NON_SECRET_NAMES.has(upper) || !SECRET_NAME.test(upper) || (options.registry && /^(NPM_CONFIG|PNPM)_/u.test(upper))) env[key] = value;
  }
  return env;
}

/** True for a name the Zana credential denylist keeps out of every plugin environment, whoever declares it. */
export function isDeniedPluginEnvName(name: string): boolean {
  return DENY.has(name.toUpperCase());
}
