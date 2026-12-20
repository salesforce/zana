/** Provider-neutral host integrations rendered by a harness into native syntax. */

/** An additional MCP server a session carries next to the host's own. */
export interface HarnessMcpServer {
  /** Bare config key, already safe for TOML and JSON config. */
  readonly name: string;
  readonly type: string;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly url?: string;
  readonly env?: Readonly<Record<string, string>>;
}

export interface HarnessMcpConnection {
  readonly url: string;
  /** Plugin-contributed servers selected for this session by the host. */
  readonly servers?: readonly HarnessMcpServer[];
  /**
   * Names of user/project-config servers the harness loads on its own that this
   * session must NOT carry (a persona MCP allowlist excludes them). A harness
   * with no clear-all switch disables each by name; names are bare config keys
   * enumerated at launch, so a server added afterwards is not covered.
   */
  readonly disabledServers?: readonly string[];
}

export interface HarnessLifecycleEndpoints {
  readonly stop?: string;
  readonly blocked?: string;
  readonly unblocked?: string;
  readonly firstPrompt?: string;
  readonly subagentStart?: string;
  readonly subagentStop?: string;
  /** Synchronous PreToolUse native-tool-policy callback (OBL-004), when the provider supports it. */
  readonly nativeTool?: string;
  readonly squadReview?: string;
}

export interface HarnessIntegrationRequest {
  /** Profile is host-validated before the adapter receives it. */
  readonly profile: string;
  readonly mcp?: HarnessMcpConnection;
  readonly guidance?: string;
  /** Absolute path of a per-session file holding a Squad seat's persona instructions (#675). */
  readonly instructionsFile?: string;
  readonly lifecycle?: HarnessLifecycleEndpoints;
  readonly auth?: Readonly<{ baseUrl?: string; token?: string }>;
}

/**
 * Native material returned to the host. Channels preserve the host's observed
 * argv/env precedence rather than making a provider rely on object-key order.
 */
export interface HarnessIntegrationContribution {
  readonly mcpArgs?: readonly string[];
  readonly guidanceArgs?: readonly string[];
  readonly hookArgs?: readonly string[];
  readonly authArgs?: readonly string[];
  readonly authEnv?: Readonly<Record<string, string>>;
  readonly mcpEnv?: Readonly<Record<string, string>>;
  /**
   * A provider whose CLI reads MCP from a discovered config FILE (OpenCode's
   * `OPENCODE_CONFIG` file-path env var) returns the env-var NAME to point at a
   * host-written file plus the file CONTENTS. This is the clobber-proof twin of
   * {@link mcpEnv}: inline-config env injection (OpenCode's
   * `OPENCODE_CONFIG_CONTENT`) is destroyed by any wrapper that OVERWRITES that
   * var (e.g. a telemetry shim), whereas a file referenced by a SEPARATE env var
   * survives — OpenCode deep-merges the file's `mcp` block back into the resolved
   * config regardless. The host owns the per-session temp-file lifecycle
   * (write / 0600 / reap / unlink) and points `<envVar>` at the path.
   */
  readonly mcpConfigFile?: Readonly<{ envVar: string; contents: string }>;
}

export interface HarnessIntegrationAdapter {
  configure(input: HarnessIntegrationRequest): HarnessIntegrationContribution;
}
