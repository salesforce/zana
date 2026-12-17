import { describe, expect, it, vi } from "vitest";
import { claudeChildEnv, claudeChildEnvLogged, claudeChildEnvReport, resetWithheldNotices, resetWithheldReports, warnWithheldOnce, withheldNoticeDeltas, withheldProbeNote } from "./child-env.js";

describe("claudeChildEnv", () => {
  it("keeps what the Claude CLI needs to run and authenticate", () => {
    const env = claudeChildEnv({
      PATH: "/usr/bin", HOME: "/home/u", LANG: "en_US.UTF-8", LC_ALL: "C", HTTPS_PROXY: "http://p:1",
      ANTHROPIC_API_KEY: "k", ANTHROPIC_BASE_URL: "https://gw", CLAUDE_CONFIG_DIR: "/c", CLAUDE_CODE_USE_BEDROCK: "1",
      AWS_SECRET_ACCESS_KEY: "a", GOOGLE_APPLICATION_CREDENTIALS: "/g.json", SSH_AUTH_SOCK: "/s", GIT_AUTHOR_NAME: "n",
      ZCC_SESSION_TOKEN: "s", ZCC_SERVER_URL: "http://x",
    });
    expect(Object.keys(env).sort()).toEqual([
      "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "AWS_SECRET_ACCESS_KEY", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CONFIG_DIR",
      "GIT_AUTHOR_NAME", "GOOGLE_APPLICATION_CREDENTIALS", "HOME", "HTTPS_PROXY", "LANG", "LC_ALL", "PATH",
      "SSH_AUTH_SOCK", "ZCC_SERVER_URL", "ZCC_SESSION_TOKEN",
    ]);
  });

  it("drops unrelated secrets and Zana host credentials", () => {
    const env = claudeChildEnv({
      PATH: "/usr/bin", GH_TOKEN: "g", GITHUB_TOKEN: "g", NPM_TOKEN: "n", SLACK_BOT_TOKEN: "s", OPENAI_API_KEY: "o",
      GIT_ASKPASS_TOKEN: "t", GIT_CONFIG_PARAMETERS: "x", ZCC_HOST_ENROLL_TOKEN: "h", ZCC_ASSET_TOKEN: "a",
      zcc_product_server_credential: "p",
    });
    expect(env).toEqual({ PATH: "/usr/bin", GIT_CONFIG_PARAMETERS: "x" });
  });

  it("passes common tool-family variables and still withholds secret-looking names inside them", () => {
    const report = claudeChildEnvReport({
      PATH: "/usr/bin", KUBECONFIG: "/k", DOCKER_HOST: "unix:///d", VIRTUAL_ENV: "/v", PYTHONPATH: "/p", CONDA_PREFIX: "/c",
      HOMEBREW_PREFIX: "/opt/homebrew", PYENV_ROOT: "/py", JAVA_TOOL_OPTIONS: "-Xmx1g", GOFLAGS: "-mod=mod",
      KUBE_TOKEN: "t", DOCKER_AUTH_CONFIG: "{}", PYTHON_KEYRING_PASSWORD: "p",
    });
    expect(Object.keys(report.env).sort()).toEqual([
      "CONDA_PREFIX", "DOCKER_HOST", "GOFLAGS", "HOMEBREW_PREFIX", "JAVA_TOOL_OPTIONS", "KUBECONFIG", "PATH", "PYENV_ROOT", "PYTHONPATH", "VIRTUAL_ENV",
    ]);
    expect(report.withheld).toEqual(["DOCKER_AUTH_CONFIG", "KUBE_TOKEN", "PYTHON_KEYRING_PASSWORD"]);
  });

  it("matches names case-insensitively and keeps original key casing", () => {
    expect(claudeChildEnv({ Path: "C:\\x", SystemRoot: "C:\\Windows" })).toEqual({ Path: "C:\\x", SystemRoot: "C:\\Windows" });
  });
});

describe("claudeChildEnvReport and warnWithheldOnce", () => {
  const source = { PATH: "/usr/bin", GH_TOKEN: "ghp_SECRETVALUE", NPM_TOKEN: "npm_SECRETVALUE", SLACK_BOT_TOKEN: "xoxb-SECRET", GIT_ASKPASS_TOKEN: "t", ZCC_HOST_ENROLL_TOKEN: "z", FOO: "bar" };

  it("lists withheld secret-looking names, sorted, without Zana credentials or plain vars", () => {
    const { env, withheld } = claudeChildEnvReport(source);
    expect(withheld).toEqual(["GH_TOKEN", "GIT_ASKPASS_TOKEN", "NPM_TOKEN", "SLACK_BOT_TOKEN"]);
    expect(env.GH_TOKEN).toBeUndefined();
    expect(claudeChildEnv(source)).toEqual(env);
  });

  it("warns once per distinct name set and never prints values", () => {
    resetWithheldReports();
    const lines: string[] = [];
    const warn = (line: string) => lines.push(line);
    expect(claudeChildEnvLogged(source, warn).PATH).toBe("/usr/bin");
    claudeChildEnvLogged(source, warn);
    claudeChildEnvLogged({ ...source, STRIPE_API_KEY: "k", PATH: "/p" }, warn);
    claudeChildEnvLogged({ PATH: "/p" }, warn);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe("Claude child env: withheld GH_TOKEN, GIT_ASKPASS_TOKEN, NPM_TOKEN, SLACK_BOT_TOKEN. Add them to the provider's environment overrides to pass them through.");
    expect(lines.join("\n")).not.toMatch(/SECRETVALUE|xoxb|=/u);
  });

  it("defaults to console.warn", () => {
    resetWithheldReports();
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    warnWithheldOnce(["A_TOKEN"]);
    expect(spy).toHaveBeenCalledOnce();
    spy.mockRestore();
  });
});

describe("withheldNoticeDeltas", () => {
  it("shows one thread notice per distinct name set per thread, names only", () => {
    resetWithheldNotices();
    const first = withheldNoticeDeltas("t1", ["GH_TOKEN", "NPM_TOKEN"]);
    expect(first).toHaveLength(1);
    expect(first[0]?.details).toBe("Zana withheld GH_TOKEN, NPM_TOKEN from this Claude session. To pass them through, add them under Settings > Harness > API keys and environment.");
    expect(withheldNoticeDeltas("t1", ["GH_TOKEN", "NPM_TOKEN"])).toEqual([]);
    expect(withheldNoticeDeltas("t1", ["GH_TOKEN"])).toHaveLength(1);
    expect(withheldNoticeDeltas("t2", ["GH_TOKEN", "NPM_TOKEN"])).toHaveLength(1);
    expect(withheldNoticeDeltas("t1", [])).toEqual([]);
  });

  it("never carries values", () => {
    resetWithheldNotices();
    const { withheld } = claudeChildEnvReport({ GH_TOKEN: "ghp_SECRETVALUE", GIT_X_TOKEN: "s3cr3t" });
    expect(JSON.stringify(withheldNoticeDeltas("t", withheld))).not.toMatch(/SECRETVALUE|s3cr3t/u);
  });
});

describe("documented Claude Code auth environment", () => {
  const documented = [
    "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS", "ANTHROPIC_MODEL",
    "ANTHROPIC_SMALL_FAST_MODEL", "ANTHROPIC_BEDROCK_BASE_URL", "ANTHROPIC_VERTEX_BASE_URL", "ANTHROPIC_VERTEX_PROJECT_ID",
    "ANTHROPIC_FOUNDRY_API_KEY", "ANTHROPIC_FOUNDRY_RESOURCE", "ANTHROPIC_FOUNDRY_BASE_URL",
    "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "CLAUDE_CODE_SKIP_BEDROCK_AUTH",
    "CLAUDE_CODE_SKIP_VERTEX_AUTH", "CLAUDE_CODE_SKIP_FOUNDRY_AUTH", "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CODE_API_KEY_HELPER_TTL_MS", "CLAUDE_CODE_CLIENT_CERT", "CLAUDE_CODE_CLIENT_KEY", "CLAUDE_CODE_CLIENT_KEY_PASSPHRASE",
    "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_BEARER_TOKEN_BEDROCK", "AWS_PROFILE", "AWS_REGION",
    "AWS_DEFAULT_REGION", "AWS_WEB_IDENTITY_TOKEN_FILE", "AWS_ROLE_ARN", "AWS_CONTAINER_AUTHORIZATION_TOKEN",
    "CLOUD_ML_REGION", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT", "CLOUDSDK_CONFIG",
    "VERTEX_REGION_CLAUDE_3_5_HAIKU", "AZURE_CLIENT_SECRET", "AZURE_TENANT_ID", "AZURE_CLIENT_ID",
    "HTTPS_PROXY", "NO_PROXY", "NODE_EXTRA_CA_CERTS", "NODE_USE_SYSTEM_CA", "UV_NATIVE_TLS", "SSL_CERT_FILE", "DISABLE_PROMPT_CACHING", "DISABLE_COST_WARNINGS",
    "API_TIMEOUT_MS", "MAX_THINKING_TOKENS", "MAX_MCP_OUTPUT_TOKENS",
  ];

  it("passes every documented Bedrock, Vertex, Foundry, gateway and settings name through, none withheld", () => {
    const source = Object.fromEntries(documented.map((name) => [name, "v"]));
    const { env, withheld } = claudeChildEnvReport(source);
    expect(withheld).toEqual([]);
    expect(Object.keys(env).sort()).toEqual([...documented].sort());
  });

  it("passes lowercase proxy names through", () => {
    expect(claudeChildEnv({ https_proxy: "http://p", no_proxy: "x" })).toEqual({ https_proxy: "http://p", no_proxy: "x" });
  });
});

describe("withheldProbeNote", () => {
  it("is empty when nothing was withheld and names variables, never values, otherwise", () => {
    expect(withheldProbeNote([])).toBe("");
    const note = withheldProbeNote(["GH_TOKEN", "NPM_TOKEN"]);
    expect(note).toContain("GH_TOKEN, NPM_TOKEN");
    expect(note).toContain("Settings > Harness > API keys and environment");
  });
});
