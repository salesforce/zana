/**
 * Environment for the spawned Claude CLI, built from the bridge process environment.
 *
 * The CLI runs arbitrary tools for a model, so it gets an allowlist, not a copy of everything the bridge can see:
 * identity and locale, proxy and TLS settings, tool-family variables, and the CLI's own configuration and auth
 * (`ANTHROPIC_*`, `CLAUDE_*`, and the Bedrock, Vertex and Foundry cloud credential families it can be pointed at).
 * Other secrets, such as `GH_TOKEN`, `NPM_TOKEN` or a Slack token, stay behind; a user who wants one in the CLI
 * sets it in the provider's environment overrides, which are applied after this filter.
 */

const BASE_NAMES = new Set([
  "HOME", "USERPROFILE", "USER", "USERNAME", "LOGNAME", "SHELL", "HOMEDRIVE", "HOMEPATH",
  "PATH", "TMPDIR", "TMP", "TEMP", "TZ", "LANG", "LANGUAGE", "TERM", "COLORTERM", "NODE_ENV",
  "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "COMSPEC", "PATHEXT", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA",
  "COMPUTERNAME", "OS",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY",
  "NODE_EXTRA_CA_CERTS", "NODE_USE_SYSTEM_CA", "UV_NATIVE_TLS", "SSL_CERT_FILE", "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE",
  "SSH_AUTH_SOCK", "SSH_ASKPASS", "SSH_ASKPASS_REQUIRE", "NODE_OPTIONS", "NODE_PATH", "NODE_NO_WARNINGS",
  "EDITOR", "VISUAL", "PAGER", "DISPLAY", "WAYLAND_DISPLAY", "CI", "FORCE_COLOR", "NO_COLOR",
  "JAVA_HOME", "GOPATH", "GOROOT", "CARGO_HOME", "RUSTUP_HOME", "PNPM_HOME", "VOLTA_HOME", "NVM_DIR", "NVM_BIN",
  "ELECTRON_RUN_AS_NODE", "API_TIMEOUT_MS", "MAX_THINKING_TOKENS", "MAX_MCP_OUTPUT_TOKENS", "DISABLE_TELEMETRY",
  // Documented non-prefixed Claude Code settings.
  "DISABLE_AUTOUPDATER", "DISABLE_BUG_COMMAND", "DISABLE_COST_WARNINGS", "DISABLE_ERROR_REPORTING",
  "DISABLE_NON_ESSENTIAL_MODEL_CALLS", "DISABLE_PROMPT_CACHING", "DISABLE_PROMPT_CACHING_HAIKU",
  "DISABLE_PROMPT_CACHING_SONNET", "DISABLE_PROMPT_CACHING_OPUS", "DISABLE_INTERLEAVED_THINKING",
  "USE_BUILTIN_RIPGREP", "SLASH_COMMAND_TOOL_CHAR_BUDGET", "ENABLE_TOOL_SEARCH",
]);
/** Families that are the CLI's own configuration or the auth route it can be pointed at. */
const OWN_PREFIXES = [
  "LC_", "XDG_", "PROGRAMFILES", "ANTHROPIC_", "CLAUDE_", "CLAUDECODE", "AWS_", "GOOGLE_", "GCLOUD_", "CLOUDSDK_",
  "CLOUD_ML_", "VERTEX_", "AZURE_", "OTEL_", "MCP_", "BASH_", "ZCC_", "BB_",
];
// Tool families the CLI's Bash tools rely on (kubectl, docker, python, go, java, version managers). Secret-looking names inside
// a family (for example KUBE_TOKEN) are still withheld and reported.
const TOOL_PREFIXES = [
  "GIT_", "GCM_", "NPM_CONFIG_", "PNPM_", "COREPACK_", "NVM_", "VOLTA_",
  "KUBE", "DOCKER_", "PYTHON", "VIRTUAL_ENV", "CONDA_", "PYENV_", "PIPX_", "UV_", "POETRY_", "HOMEBREW_", "ASDF_", "MISE_",
  "RBENV_", "RUBY", "SDKMAN_", "GRADLE_", "MAVEN_", "M2_", "JAVA_TOOL_OPTIONS", "JDK_JAVA_OPTIONS", "GOFLAGS", "GOPROXY",
  "GOPRIVATE", "GONOSUMDB", "GOMODCACHE", "GOCACHE", "GOBIN", "CARGO_", "RUSTFLAGS", "DENO_", "BUN_",
];
const SECRET_NAME = /(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY|_AUTH(?:$|_|TOKEN)|PRIVATE_?KEY)/u;
const NON_SECRET_NAMES = new Set(["GCM_CREDENTIAL_STORE", "GCM_CREDENTIAL_CACHE_OPTIONS", "NPM_CONFIG_AUTH_TYPE"]);
/** Zana host and server credentials that never belong in an agent process. */
const ZANA_DENYLIST = new Set([
  "ZCC_HOST_ENROLL_TOKEN", "ZCC_PRODUCT_SERVER_CREDENTIAL", "ZCC_PEER_STORAGE_BOOT_KEY", "ZCC_PEER_STORAGE_KEY_REASON",
  "ZCC_DEV_PEER_KEY_FILE", "ZCC_E2E_PEER_BOOT_KEY_HEX", "ZCC_ASSET_TOKEN", "ZCC_LIVE_PRODUCT_SERVER_CREDENTIAL",
]);

export interface ClaudeChildEnvReport {
  env: NodeJS.ProcessEnv;
  /** Names (never values) of secret-looking variables that were left out. Zana's own credentials are not listed. */
  withheld: string[];
}

export function claudeChildEnvReport(source: NodeJS.ProcessEnv = process.env): ClaudeChildEnvReport {
  const env: NodeJS.ProcessEnv = {};
  const withheld: string[] = [];
  for (const [key, value] of Object.entries(source)) {
    if (typeof value !== "string") continue;
    const upper = key.toUpperCase();
    if (ZANA_DENYLIST.has(upper)) continue;
    if (BASE_NAMES.has(upper) || OWN_PREFIXES.some((prefix) => upper.startsWith(prefix))) {
      env[key] = value;
    } else if (TOOL_PREFIXES.some((prefix) => upper.startsWith(prefix))) {
      if (NON_SECRET_NAMES.has(upper) || !SECRET_NAME.test(upper)) env[key] = value;
      else withheld.push(key);
    } else if (SECRET_NAME.test(upper)) {
      withheld.push(key);
    }
  }
  return { env, withheld: withheld.sort() };
}

export function claudeChildEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return claudeChildEnvReport(source).env;
}

const reportedWithheld = new Set<string>();

/** Warn once per distinct set of withheld names. Logs names only, never values. */
export function warnWithheldOnce(withheld: readonly string[], warn: (line: string) => void = console.warn): void {
  if (withheld.length === 0) return;
  const names = withheld.join(", ");
  if (reportedWithheld.has(names)) return;
  reportedWithheld.add(names);
  warn(`Claude child env: withheld ${names}. Add them to the provider's environment overrides to pass them through.`);
}

/** Test seam: forget which name sets were already reported. */
export function resetWithheldReports(): void {
  reportedWithheld.clear();
}

/** Filter for a spawn and report what was withheld. */
export function claudeChildEnvLogged(source: NodeJS.ProcessEnv = process.env, warn?: (line: string) => void): NodeJS.ProcessEnv {
  const { env, withheld } = claudeChildEnvReport(source);
  warnWithheldOnce(withheld, warn);
  return env;
}

const noticedByThread = new Map<string, Set<string>>();

/**
 * Thread-visible notice for withheld names: one `provider.warning` per distinct name set per thread.
 * Names only, never values. Returns no deltas when nothing was withheld or the set was already shown.
 */
export function withheldNoticeDeltas(
  threadId: string,
  withheld: readonly string[],
): Array<{ kind: "provider.warning"; summary: string; details: string; vouchedTurn: true }> {
  if (withheld.length === 0) return [];
  const names = withheld.join(", ");
  let seen = noticedByThread.get(threadId);
  if (!seen) noticedByThread.set(threadId, (seen = new Set()));
  if (seen.has(names)) return [];
  seen.add(names);
  return [{
    kind: "provider.warning",
    summary: `Zana withheld ${names} from this Claude session`,
    details: `Zana withheld ${names} from this Claude session. To pass them through, add them under Settings > Harness > API keys and environment.`,
    vouchedTurn: true,
  }];
}

export function resetWithheldNotices(): void {
  noticedByThread.clear();
}

/** Non-thread notice (health, usage, model list): one sentence naming withheld variables, never values. */
export function withheldProbeNote(withheld: readonly string[]): string {
  if (withheld.length === 0) return "";
  return ` Zana withheld ${withheld.join(", ")} from this Claude check. To pass them through, add them under Settings > Harness > API keys and environment.`;
}
