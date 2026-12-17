/**
 * Drives the user-installed `claude` CLI over its stream-json control
 * protocol: one child process per query, NDJSON in both directions, and a
 * request/response control channel multiplexed onto the same pipes.
 *
 * Limits (Electron main once truncated piped child output, so every bound is
 * explicit): one stdout line is capped at {@link MAX_STDOUT_LINE_CHARS};
 * control requests time out; the child is SIGTERMed then SIGKILLed on close;
 * every pending request, handler and timer is released on every exit path.
 */
import { claudeChildEnvLogged } from "./child-env.js";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import type { ClaudePermissionMode } from "../interactive-contract.js";
import {
  canUseToolRequestSchema,
  claudeInitializeResponseSchema,
  claudeGetSettingsResponseSchema,
  claudeUsageResponseSchema,
  controlCancelRequestSchema,
  controlResponseSchema,
  hookCallbackRequestSchema,
  inboundControlRequestSchema,
  keepAliveSchema,
  mcpMessageRequestSchema,
  streamMessageEnvelopeSchema,
  type ClaudeCanUseTool,
  type ClaudeEffort,
  type ClaudeGetSettingsResponse,
  type ClaudeHookCallback,
  type ClaudeHookEvent,
  type ClaudeHookInput,
  type ClaudeHooks,
  type ClaudeInboundControlRequest,
  type ClaudeInitializeResponse,
  type ClaudeInProcessMcpServerConfig,
  type ClaudeLocalPlugin,
  type ClaudeMcpServerConfig,
  type ClaudeOutboundControlRequest,
  type ClaudePermissionResult,
  type ClaudeSandboxSettings,
  type ClaudeSettings,
  type ClaudeSettingSource,
  type ClaudeStreamMessage,
  type ClaudeSystemPrompt,
  type ClaudeThinkingConfig,
  type ClaudeUsageResponse,
  type ClaudeUserInputMessage,
} from "./claude-wire-types.js";
import { MissingClaudeCliError, unstartableClaudeCliGuidance } from "./missing-cli-error.js";
import { resolveClaudeCodeExecutable } from "./session-options.js";
import { findClaudeTranscript, readClaudeTranscriptCwd } from "./session-name.js";
import { resolveClaudeLaunch } from "./windows-claude-launch.js";

export const MAX_STDOUT_LINE_CHARS = 32 * 1024 * 1024;
export const DEFAULT_CONTROL_REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_INITIALIZE_TIMEOUT_MS = 90_000;
const KILL_GRACE_MS = 5_000;
const MAX_SKIPPED_LINE_DIAGNOSTICS = 8;

export interface ClaudeQueryOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  /** Resolved `claude` executable; resolved from env/PATH when omitted. */
  pathToClaudeCodeExecutable?: string;
  systemPrompt?: ClaudeSystemPrompt;
  model?: string;
  effort?: ClaudeEffort;
  thinking?: ClaudeThinkingConfig;
  permissionMode?: ClaudePermissionMode;
  allowDangerouslySkipPermissions?: boolean;
  includePartialMessages?: boolean;
  settingSources?: ClaudeSettingSource[];
  persistSession?: boolean;
  maxTurns?: number;
  mcpServers?: Record<string, ClaudeMcpServerConfig>;
  allowedTools?: string[];
  disallowedTools?: string[];
  canUseTool?: ClaudeCanUseTool;
  hooks?: ClaudeHooks;
  sandbox?: ClaudeSandboxSettings;
  settings?: ClaudeSettings;
  resume?: string;
  forkSession?: boolean;
  resumeSessionAt?: string;
  sessionId?: string;
  additionalDirectories?: string[];
  plugins?: ClaudeLocalPlugin[];
  skills?: string[];
  /** Extra CLI flags: `{ chrome: null }` -> `--chrome`, `{ name: "x" }` -> `--name x`. */
  extraArgs?: Record<string, string | null>;
  stderr?: (data: string) => void;
  abortController?: AbortController;
  /** Observes the spawned child (provider bridge I/O recording). */
  onSpawn?: (child: ChildProcessWithoutNullStreams) => void;
  controlRequestTimeoutMs?: number;
  initializeTimeoutMs?: number;
  /** Parent of the per-query private config dir (tests); the OS temp dir otherwise. */
  configDirRoot?: string;
  /** Lower the stdout line cap (tests); never raises it past the default. */
  maxStdoutLineChars?: number;
}

export interface ClaudeQuery extends AsyncIterable<ClaudeStreamMessage> {
  initializationResult(): Promise<ClaudeInitializeResponse>;
  setModel(model: string | undefined): Promise<void>;
  setPermissionMode(mode: ClaudePermissionMode): Promise<void>;
  applyFlagSettings(settings: ClaudeSettings): Promise<void>;
  stopTask(taskId: string): Promise<void>;
  renameSession(title: string): Promise<void>;
  interrupt(): Promise<void>;
  getUsage(): Promise<ClaudeUsageResponse>;
  /** Effective merged settings (managed, user, project, local, flags). */
  getSettings(): Promise<ClaudeGetSettingsResponse>;
  close(): void;
}

export interface ClaudeQueryParams {
  prompt: AsyncIterable<ClaudeUserInputMessage>;
  options: ClaudeQueryOptions;
}

// ---------------------------------------------------------------------------
// argv
// ---------------------------------------------------------------------------

function isInProcessMcpServer(
  config: ClaudeMcpServerConfig,
): config is ClaudeInProcessMcpServerConfig {
  return config.type === "sdk";
}

/**
 * Writes one JSON config the CLI reads by path (`--mcp-config`, `--settings`)
 * and returns that path. External MCP definitions carry `env` and HTTP
 * headers and settings can carry `env` / `apiKeyHelper`, so they never go on
 * argv, which any local user can read through `ps` or `/proc`.
 */
export type ClaudeCliConfigFileWriter = (
  name: "mcp-config.json" | "settings.json",
  json: string,
) => string;

export function buildClaudeCliArgs(
  options: ClaudeQueryOptions,
  writeConfigFile: ClaudeCliConfigFileWriter,
): string[] {
  const args = [
    "--output-format",
    "stream-json",
    "--verbose",
    "--input-format",
    "stream-json",
  ];
  if (options.thinking?.type === "adaptive") {
    args.push("--thinking", "adaptive");
    if (options.thinking.display) {
      args.push("--thinking-display", options.thinking.display);
    }
  } else if (options.thinking?.type === "disabled") {
    args.push("--thinking", "disabled");
  }
  if (options.effort) args.push("--effort", options.effort);
  if (options.maxTurns !== undefined) {
    args.push("--max-turns", String(options.maxTurns));
  }
  if (options.model) args.push("--model", options.model);
  if (options.canUseTool) args.push("--permission-prompt-tool", "stdio");
  const allowedTools = [
    ...(options.allowedTools ?? []),
    ...(options.skills ?? []).map((skill) => `Skill(${skill})`),
  ];
  if (allowedTools.length > 0) {
    args.push("--allowedTools", allowedTools.join(","));
  }
  if (options.disallowedTools && options.disallowedTools.length > 0) {
    args.push("--disallowedTools", options.disallowedTools.join(","));
  }
  const externalMcpServers = Object.fromEntries(
    Object.entries(options.mcpServers ?? {}).filter(
      ([, config]) => !isInProcessMcpServer(config),
    ),
  );
  if (Object.keys(externalMcpServers).length > 0) {
    args.push(
      "--mcp-config",
      writeConfigFile(
        "mcp-config.json",
        JSON.stringify({ mcpServers: externalMcpServers }),
      ),
    );
  }
  args.push(
    `--setting-sources=${(options.settingSources ?? ["user", "project", "local"]).join(",")}`,
  );
  if (options.permissionMode) {
    args.push("--permission-mode", options.permissionMode);
  }
  if (options.allowDangerouslySkipPermissions) {
    args.push("--allow-dangerously-skip-permissions");
  }
  if (options.includePartialMessages) args.push("--include-partial-messages");
  for (const dir of options.additionalDirectories ?? []) {
    args.push("--add-dir", dir);
  }
  for (const plugin of options.plugins ?? []) {
    args.push("--plugin-dir", plugin.path);
  }
  if (options.resume) args.push("--resume", options.resume);
  if (options.resume && options.forkSession) args.push("--fork-session");
  if (options.resume && options.resumeSessionAt) {
    args.push("--resume-session-at", options.resumeSessionAt);
  }
  if (options.sessionId && (!options.resume || options.forkSession)) {
    args.push(`--session-id=${options.sessionId}`);
  }
  if (options.persistSession === false) args.push("--no-session-persistence");
  for (const [flag, value] of Object.entries(options.extraArgs ?? {})) {
    if (value === null) args.push(`--${flag}`);
    else args.push(`--${flag}`, value);
  }
  const settings: ClaudeSettings = {
    ...(options.settings ?? {}),
    ...(options.sandbox ? { sandbox: options.sandbox } : {}),
  };
  if (Object.keys(settings).length > 0) {
    args.push("--settings", writeConfigFile("settings.json", JSON.stringify(settings)));
  }
  return args;
}

/**
 * One query's private config directory: created on first write under the OS
 * temp dir (mode 0700, files 0600), removed by {@link dispose}. The query
 * disposes it on every exit path: child close, spawn failure, abort, and a
 * throw while starting.
 */
export class ClaudeCliConfigDir {
  private dir: string | undefined;

  constructor(private readonly root: string = tmpdir()) {}

  /** The directory, once a file was written; undefined after dispose. */
  get path(): string | undefined {
    return this.dir;
  }

  readonly write: ClaudeCliConfigFileWriter = (name, json) => {
    if (this.dir === undefined) {
      this.dir = mkdtempSync(join(this.root, "zcc-claude-cli-"));
      chmodSync(this.dir, 0o700);
    }
    const file = join(this.dir, name);
    writeFileSync(file, json, { encoding: "utf8", mode: 0o600, flag: "wx" });
    return file;
  };

  dispose(): void {
    const dir = this.dir;
    this.dir = undefined;
    if (dir === undefined) return;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best effort: the OS temp cleaner reclaims a directory left behind.
    }
  }
}

interface InitializeRequestParts {
  hookCallbacks: Map<string, ClaudeHookCallback>;
  request: Extract<ClaudeOutboundControlRequest, { subtype: "initialize" }>;
}

export function buildInitializeRequest(
  options: ClaudeQueryOptions,
): InitializeRequestParts {
  const hookCallbacks = new Map<string, ClaudeHookCallback>();
  const hooks: NonNullable<InitializeRequestParts["request"]["hooks"]> = {};
  for (const [event, matchers] of Object.entries(options.hooks ?? {}) as Array<
    [ClaudeHookEvent, NonNullable<ClaudeHooks[ClaudeHookEvent]>]
  >) {
    if (matchers.length === 0) continue;
    hooks[event] = matchers.map((matcher) => ({
      ...(matcher.matcher !== undefined ? { matcher: matcher.matcher } : {}),
      hookCallbackIds: matcher.hooks.map((callback) => {
        const id = `hook_${hookCallbacks.size}`;
        hookCallbacks.set(id, callback);
        return id;
      }),
      ...(matcher.timeout !== undefined ? { timeout: matcher.timeout } : {}),
    }));
  }
  const sdkMcpServers = Object.entries(options.mcpServers ?? {})
    .filter(([, config]) => isInProcessMcpServer(config))
    .map(([name]) => name);
  const systemPrompt = options.systemPrompt;
  return {
    hookCallbacks,
    request: {
      subtype: "initialize",
      ...(Object.keys(hooks).length > 0 ? { hooks } : {}),
      ...(sdkMcpServers.length > 0 ? { sdkMcpServers } : {}),
      ...(typeof systemPrompt === "string" ? { systemPrompt } : {}),
      ...(typeof systemPrompt === "object" && systemPrompt.append
        ? { appendSystemPrompt: systemPrompt.append }
        : {}),
      ...(options.skills && options.skills.length > 0
        ? { skills: [...options.skills] }
        : {}),
    },
  };
}

// ---------------------------------------------------------------------------
// In-process MCP servers served over `mcp_message`
// ---------------------------------------------------------------------------

type JsonRpcId = string | number;

function jsonRpcId(message: Record<string, unknown>): JsonRpcId | undefined {
  const id = message.id;
  return typeof id === "string" || typeof id === "number" ? id : undefined;
}

/** An MCP transport whose peer is the CLI's MCP client on the control channel. */
export class ControlChannelMcpTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  private readonly pending = new Map<
    JsonRpcId,
    { resolve: (message: JSONRPCMessage) => void; reject: (error: Error) => void }
  >();
  private closed = false;

  async start(): Promise<void> {}

  async send(message: JSONRPCMessage): Promise<void> {
    const record = message as Record<string, unknown>;
    const id = jsonRpcId(record);
    const isResponse = id !== undefined && ("result" in record || "error" in record);
    if (!isResponse) return; // server-initiated traffic has no return path
    const waiter = this.pending.get(id);
    if (!waiter) return;
    this.pending.delete(id);
    waiter.resolve(message);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const error = new Error("MCP transport closed");
    for (const waiter of this.pending.values()) waiter.reject(error);
    this.pending.clear();
    this.onclose?.();
  }

  /** Deliver one CLI message; resolve with the server's JSON-RPC reply. */
  async handle(message: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (this.closed) throw new Error("MCP transport closed");
    const id = jsonRpcId(message);
    if (id === undefined || typeof message.method !== "string") {
      this.onmessage?.(message as JSONRPCMessage);
      return { jsonrpc: "2.0", result: {}, id: 0 };
    }
    const reply = new Promise<JSONRPCMessage>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
    this.onmessage?.(message as JSONRPCMessage);
    return (await reply) as Record<string, unknown>;
  }
}

// ---------------------------------------------------------------------------
// Bounded NDJSON line splitter
// ---------------------------------------------------------------------------

export class NdjsonLineSplitter {
  private chunks: string[] = [];
  private length = 0;

  constructor(
    private readonly maxLineChars: number,
    private readonly onLine: (line: string) => void,
    private readonly onOversize: () => void,
  ) {}

  push(chunk: string): void {
    let start = 0;
    for (;;) {
      const newline = chunk.indexOf("\n", start);
      if (newline < 0) break;
      const piece = chunk.slice(start, newline);
      if (this.length + piece.length > this.maxLineChars) {
        this.overflow();
        return;
      }
      this.chunks.push(piece);
      const line = this.chunks.join("");
      this.chunks = [];
      this.length = 0;
      this.onLine(line);
      start = newline + 1;
    }
    const rest = chunk.slice(start);
    if (rest.length === 0) return;
    if (this.length + rest.length > this.maxLineChars) {
      this.overflow();
      return;
    }
    this.chunks.push(rest);
    this.length += rest.length;
  }

  flush(): void {
    if (this.length === 0) return;
    const line = this.chunks.join("");
    this.chunks = [];
    this.length = 0;
    this.onLine(line);
  }

  private overflow(): void {
    this.chunks = [];
    this.length = 0;
    this.onOversize();
  }
}

// ---------------------------------------------------------------------------
// Query
// ---------------------------------------------------------------------------

interface PendingOutbound {
  resolve: (response: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  subtype: string;
  timer: ReturnType<typeof setTimeout>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null
    ? (error as { code?: unknown }).code
    : undefined;
}

/**
 * ENOENT: no CLI. EINVAL / EACCES: the file exists but cannot be started (on
 * Windows, a `.cmd` shim spawned without a shell). Both surface as the
 * not-installed error, with guidance that names the fix.
 */
export function toSpawnError(error: unknown, command: string): unknown {
  const code = errorCode(error);
  const cause = error instanceof Error ? error : new Error(String(error));
  if (code === "ENOENT") return new MissingClaudeCliError(cause);
  if (code === "EINVAL" || code === "EACCES") {
    return new MissingClaudeCliError(cause, unstartableClaudeCliGuidance(command, code));
  }
  return error;
}

function resolveExecutable(options: ClaudeQueryOptions): string {
  if (options.pathToClaudeCodeExecutable) {
    return options.pathToClaudeCodeExecutable;
  }
  const resolved = resolveClaudeCodeExecutable({
    env: options.env ?? process.env,
  });
  if (!resolved) {
    throw new MissingClaudeCliError(new Error("claude executable not found"));
  }
  return resolved;
}

function buildChildEnv(env: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  const base = env ? { ...env } : claudeChildEnvLogged(process.env);
  // Claude Code tailors stream-json behaviour (no TTY prompts, control
  // channel answers) to SDK-style hosts; this host speaks that protocol.
  if (!base.CLAUDE_CODE_ENTRYPOINT) base.CLAUDE_CODE_ENTRYPOINT = "sdk-ts";
  return base;
}

function toPermissionResponse(
  result: ClaudePermissionResult,
  input: Record<string, unknown>,
  toolUseId: string,
): Record<string, unknown> {
  if (result.behavior === "allow") {
    return {
      behavior: "allow",
      updatedInput: result.updatedInput ?? input,
      ...(result.updatedPermissions !== undefined
        ? { updatedPermissions: result.updatedPermissions }
        : {}),
      ...(result.decisionClassification !== undefined
        ? { decisionClassification: result.decisionClassification }
        : {}),
      toolUseID: result.toolUseID ?? toolUseId,
    };
  }
  return {
    behavior: "deny",
    message: result.message,
    ...(result.interrupt !== undefined ? { interrupt: result.interrupt } : {}),
    ...(result.decisionClassification !== undefined
      ? { decisionClassification: result.decisionClassification }
      : {}),
    toolUseID: result.toolUseID ?? toolUseId,
  };
}

class ClaudeCliQuery implements ClaudeQuery {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly hookCallbacks: Map<string, ClaudeHookCallback>;
  private readonly mcpTransports = new Map<string, ControlChannelMcpTransport>();
  private readonly mcpServers: ClaudeInProcessMcpServerConfig[] = [];
  private readonly pendingOutbound = new Map<string, PendingOutbound>();
  private readonly inboundHandlers = new Map<string, AbortController>();
  private readonly messages: ClaudeStreamMessage[] = [];
  private messageWaiter: (() => void) | null = null;
  private readonly initialization: Promise<ClaudeInitializeResponse>;
  private terminalError: Error | null = null;
  private finished = false;
  private closedByHost = false;
  private stdinEnded = false;
  private inputDone = false;
  private turnInFlight = false;
  private killTimer: ReturnType<typeof setTimeout> | undefined;
  private skippedLines = 0;
  private readonly onAbort = (): void => this.close();
  private readonly splitter: NdjsonLineSplitter;
  private readonly configDir: ClaudeCliConfigDir;

  constructor(
    prompt: AsyncIterable<ClaudeUserInputMessage>,
    private readonly options: ClaudeQueryOptions,
  ) {
    const command = resolveExecutable(options);
    const initialize = buildInitializeRequest(options);
    this.hookCallbacks = initialize.hookCallbacks;
    for (const config of Object.values(options.mcpServers ?? {})) {
      if (isInProcessMcpServer(config)) this.mcpServers.push(config);
    }
    const maxLineChars = Math.min(
      options.maxStdoutLineChars ?? MAX_STDOUT_LINE_CHARS,
      MAX_STDOUT_LINE_CHARS,
    );
    this.splitter = new NdjsonLineSplitter(
      maxLineChars,
      (line) => this.handleLine(line),
      () =>
        this.fail(
          new Error(
            `Claude Code emitted a stream-json line over ${maxLineChars} characters`,
          ),
        ),
    );

    this.configDir = new ClaudeCliConfigDir(options.configDirRoot);
    let launch: ReturnType<typeof resolveClaudeLaunch>;
    try {
      launch = resolveClaudeLaunch(
        command,
        buildClaudeCliArgs(options, this.configDir.write),
        { env: options.env ?? process.env },
      );
    } catch (error) {
      this.configDir.dispose();
      throw error;
    }
    try {
      this.child = spawn(launch.command, launch.args, {
        cwd: options.cwd,
        env: buildChildEnv(options.env),
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      });
    } catch (error) {
      this.configDir.dispose();
      throw toSpawnError(error, command);
    }
    options.onSpawn?.(this.child);
    this.child.stdin.on("error", () => {
      // EPIPE after the CLI exits; the exit handler reports the failure.
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.splitter.push(chunk));
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk: string) => options.stderr?.(chunk));
    this.child.on("error", (error) => {
      const mapped = toSpawnError(error, command);
      this.fail(mapped instanceof Error ? mapped : error);
    });
    this.child.on("close", (code, signal) => this.handleClose(code, signal));
    options.abortController?.signal.addEventListener("abort", this.onAbort, {
      once: true,
    });
    if (options.abortController?.signal.aborted) queueMicrotask(this.onAbort);

    this.initialization = Promise.all(
      this.mcpServers.map((server) => this.connectMcpServer(server)),
    )
      .then(() =>
        this.request(
          initialize.request,
          options.initializeTimeoutMs ?? DEFAULT_INITIALIZE_TIMEOUT_MS,
        ),
      )
      .then((response) => claudeInitializeResponseSchema.parse(response));
    // An initialize failure ends the session and surfaces through the iterator.
    this.initialization.catch((error: unknown) =>
      this.fail(error instanceof Error ? error : new Error(String(error))),
    );
    void this.pumpInput(prompt);
  }

  // -- public surface -------------------------------------------------------

  initializationResult(): Promise<ClaudeInitializeResponse> {
    return this.initialization;
  }

  async setModel(model: string | undefined): Promise<void> {
    await this.request({ subtype: "set_model", ...(model ? { model } : {}) });
  }

  async setPermissionMode(mode: ClaudePermissionMode): Promise<void> {
    await this.request({ subtype: "set_permission_mode", mode });
  }

  async applyFlagSettings(settings: ClaudeSettings): Promise<void> {
    await this.request({ subtype: "apply_flag_settings", settings });
  }

  async stopTask(taskId: string): Promise<void> {
    await this.request({ subtype: "stop_task", task_id: taskId });
  }

  async renameSession(title: string): Promise<void> {
    await this.request({ subtype: "rename_session", title, source: "host" });
  }

  async interrupt(): Promise<void> {
    await this.request({ subtype: "interrupt" });
  }

  async getUsage(): Promise<ClaudeUsageResponse> {
    const response = await this.request({ subtype: "get_usage", skip_behaviors: true });
    return claudeUsageResponseSchema.parse(response);
  }

  async getSettings(): Promise<ClaudeGetSettingsResponse> {
    return claudeGetSettingsResponseSchema.parse(
      await this.request({ subtype: "get_settings" }),
    );
  }

  close(): void {
    if (this.finished) return;
    this.terminate();
    this.rejectAllPending(new Error("Claude Code session closed"));
  }

  [Symbol.asyncIterator](): AsyncIterator<ClaudeStreamMessage> {
    return {
      next: async () => {
        for (;;) {
          const message = this.messages.shift();
          if (message) return { value: message, done: false };
          if (this.finished) {
            if (this.terminalError) {
              const error = this.terminalError;
              this.terminalError = null;
              throw error;
            }
            return { value: undefined, done: true };
          }
          await new Promise<void>((resolve) => {
            this.messageWaiter = resolve;
          });
        }
      },
      return: async () => {
        this.close();
        return { value: undefined, done: true };
      },
    };
  }

  // -- outbound -------------------------------------------------------------

  private writeLine(payload: unknown): boolean {
    if (this.stdinEnded || this.finished || !this.child.stdin.writable) {
      return false;
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    return true;
  }

  private request(
    request: ClaudeOutboundControlRequest,
    timeoutMs = this.options.controlRequestTimeoutMs ?? DEFAULT_CONTROL_REQUEST_TIMEOUT_MS,
  ): Promise<Record<string, unknown>> {
    if (this.finished || this.stdinEnded) {
      return Promise.reject(
        new Error(`Claude Code session is not running (${request.subtype})`),
      );
    }
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingOutbound.delete(requestId);
        reject(
          new Error(
            `Claude Code did not answer ${request.subtype} within ${timeoutMs}ms`,
          ),
        );
      }, timeoutMs);
      timer.unref?.();
      this.pendingOutbound.set(requestId, {
        resolve,
        reject,
        subtype: request.subtype,
        timer,
      });
      this.writeLine({ request_id: requestId, type: "control_request", request });
    });
  }

  private async pumpInput(prompt: AsyncIterable<ClaudeUserInputMessage>): Promise<void> {
    try {
      for await (const message of prompt) {
        if (this.finished) break;
        this.turnInFlight = true;
        this.writeLine(message);
      }
    } catch (error) {
      this.fail(new Error(`Claude input stream failed: ${errorMessage(error)}`));
      return;
    }
    this.inputDone = true;
    // Closing stdin while a turn runs would strand its permission and hook
    // callbacks; wait for that turn's result.
    if (!this.turnInFlight) this.endStdin();
  }

  private endStdin(): void {
    if (this.stdinEnded) return;
    this.stdinEnded = true;
    try {
      this.child.stdin.end();
    } catch {
      // Already closed.
    }
  }

  // -- inbound --------------------------------------------------------------

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (trimmed.length === 0) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      this.noteSkippedLine(trimmed);
      return;
    }
    const control = inboundControlRequestSchema.safeParse(parsed);
    if (control.success) {
      void this.handleControlRequest(control.data);
      return;
    }
    const response = controlResponseSchema.safeParse(parsed);
    if (response.success) {
      this.handleControlResponse(response.data.response);
      return;
    }
    const cancel = controlCancelRequestSchema.safeParse(parsed);
    if (cancel.success) {
      const handler = this.inboundHandlers.get(cancel.data.request_id);
      this.inboundHandlers.delete(cancel.data.request_id);
      handler?.abort();
      return;
    }
    if (keepAliveSchema.safeParse(parsed).success) return;
    const envelope = streamMessageEnvelopeSchema.safeParse(parsed);
    if (!envelope.success || envelope.data.type.startsWith("control_")) {
      this.noteSkippedLine(trimmed);
      return;
    }
    const message = envelope.data as unknown as ClaudeStreamMessage;
    if (message.type === "result") {
      this.turnInFlight = false;
      if (this.inputDone) this.endStdin();
    }
    this.enqueue(message);
  }

  private noteSkippedLine(line: string): void {
    this.skippedLines += 1;
    if (this.skippedLines <= MAX_SKIPPED_LINE_DIAGNOSTICS) {
      this.options.stderr?.(
        `[zcc] ignored non-protocol stdout line: ${line.slice(0, 200)}\n`,
      );
    }
  }

  private handleControlResponse(
    response: ReturnType<typeof controlResponseSchema.parse>["response"],
  ): void {
    const pending = this.pendingOutbound.get(response.request_id);
    if (!pending) return;
    this.pendingOutbound.delete(response.request_id);
    clearTimeout(pending.timer);
    if (response.subtype === "success") {
      pending.resolve(response.response ?? {});
    } else {
      pending.reject(
        new Error(response.error ?? `Claude Code rejected ${pending.subtype}`),
      );
    }
  }

  private async handleControlRequest(
    message: ClaudeInboundControlRequest,
  ): Promise<void> {
    const requestId = message.request_id;
    const controller = new AbortController();
    this.inboundHandlers.set(requestId, controller);
    try {
      const response = await this.dispatchControlRequest(
        message.request,
        controller.signal,
        requestId,
      );
      if (!controller.signal.aborted) {
        this.writeLine({
          type: "control_response",
          response: { subtype: "success", request_id: requestId, response },
        });
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        this.writeLine({
          type: "control_response",
          response: {
            subtype: "error",
            request_id: requestId,
            error: errorMessage(error),
          },
        });
      }
    } finally {
      this.inboundHandlers.delete(requestId);
    }
  }

  private async dispatchControlRequest(
    request: ClaudeInboundControlRequest["request"],
    signal: AbortSignal,
    requestId: string,
  ): Promise<Record<string, unknown>> {
    switch (request.subtype) {
      case "can_use_tool": {
        const parsed = canUseToolRequestSchema.parse(request);
        if (!this.options.canUseTool) {
          throw new Error("No tool permission handler is registered");
        }
        const result = await this.options.canUseTool(parsed.tool_name, parsed.input, {
          signal,
          requestId,
          toolUseID: parsed.tool_use_id,
          ...(parsed.permission_suggestions !== undefined
            ? { suggestions: parsed.permission_suggestions }
            : {}),
          ...(parsed.blocked_path !== undefined ? { blockedPath: parsed.blocked_path } : {}),
          ...(parsed.decision_reason !== undefined
            ? { decisionReason: parsed.decision_reason }
            : {}),
          ...(parsed.title !== undefined ? { title: parsed.title } : {}),
          ...(parsed.display_name !== undefined ? { displayName: parsed.display_name } : {}),
          ...(parsed.description !== undefined ? { description: parsed.description } : {}),
          ...(parsed.agent_id !== undefined ? { agentID: parsed.agent_id } : {}),
        });
        return toPermissionResponse(result, parsed.input, parsed.tool_use_id);
      }
      case "hook_callback": {
        const parsed = hookCallbackRequestSchema.parse(request);
        const callback = this.hookCallbacks.get(parsed.callback_id);
        if (!callback) {
          throw new Error(`Unknown hook callback: ${parsed.callback_id}`);
        }
        const output = await callback(
          parsed.input as unknown as ClaudeHookInput,
          parsed.tool_use_id,
          { signal },
        );
        return output as Record<string, unknown>;
      }
      case "mcp_message": {
        const parsed = mcpMessageRequestSchema.parse(request);
        const transport = this.mcpTransports.get(parsed.server_name);
        if (!transport) {
          throw new Error(`Unknown MCP server: ${parsed.server_name}`);
        }
        return { mcp_response: await transport.handle(parsed.message) };
      }
      default:
        throw new Error(`Unsupported control request: ${request.subtype}`);
    }
  }

  private async connectMcpServer(config: ClaudeInProcessMcpServerConfig): Promise<void> {
    const transport = new ControlChannelMcpTransport();
    // A restarted query reuses the session's server instance.
    if (config.instance.isConnected()) await config.instance.close();
    await config.instance.connect(transport);
    this.mcpTransports.set(config.name, transport);
  }

  // -- lifecycle ------------------------------------------------------------

  private enqueue(message: ClaudeStreamMessage): void {
    this.messages.push(message);
    this.wake();
  }

  private wake(): void {
    const waiter = this.messageWaiter;
    this.messageWaiter = null;
    waiter?.();
  }

  private fail(error: Error): void {
    if (this.finished || this.closedByHost) return;
    this.terminalError = error;
    this.terminate();
  }

  /** Stop the child: SIGTERM now, SIGKILL after a grace period. */
  private terminate(): void {
    this.closedByHost = true;
    this.endStdin();
    const child = this.child as ChildProcessWithoutNullStreams | undefined;
    if (!child || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
      this.finish();
      return;
    }
    child.kill("SIGTERM");
    if (!this.killTimer) {
      this.killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
        }
      }, KILL_GRACE_MS);
      this.killTimer.unref?.();
    }
  }

  private handleClose(code: number | null, signal: NodeJS.Signals | null): void {
    this.splitter.flush();
    // Claude exits 1 when its input closes after a turn that ended in error
    // (an interrupt, say). Once every turn has its result and the host ended
    // input, that exit is a normal shutdown, not a failure.
    const cleanShutdown = this.inputDone && !this.turnInFlight && signal === null;
    if (
      !this.terminalError &&
      !this.closedByHost &&
      !cleanShutdown &&
      (code !== 0 || signal !== null)
    ) {
      this.terminalError = new Error(
        signal !== null
          ? `Claude Code process terminated by ${signal}`
          : `Claude Code process exited with code ${code}`,
      );
    }
    this.finish();
  }

  private finish(): void {
    if (this.finished) return;
    this.finished = true;
    this.stdinEnded = true;
    this.configDir.dispose();
    if (this.killTimer) clearTimeout(this.killTimer);
    this.options.abortController?.signal.removeEventListener("abort", this.onAbort);
    this.rejectAllPending(
      this.terminalError ?? new Error("Claude Code process exited"),
    );
    for (const controller of this.inboundHandlers.values()) controller.abort();
    this.inboundHandlers.clear();
    for (const server of this.mcpServers) {
      void server.instance.close().catch(() => undefined);
    }
    this.mcpTransports.clear();
    this.wake();
  }

  private rejectAllPending(error: Error): void {
    for (const pending of this.pendingOutbound.values()) {
      clearTimeout(pending.timer);
      pending.reject(
        new Error(`${error.message} before answering ${pending.subtype}`, {
          cause: error,
        }),
      );
    }
    this.pendingOutbound.clear();
  }
}

/** Start one `claude` process. Throws {@link MissingClaudeCliError} synchronously when no CLI resolves. */
export function query(params: ClaudeQueryParams): ClaudeQuery {
  return new ClaudeCliQuery(params.prompt, params.options);
}

/** A prompt that yields nothing until `signal` aborts: initialize-only sessions. */
export async function* idleClaudePrompt(
  signal: AbortSignal,
): AsyncGenerator<ClaudeUserInputMessage> {
  if (signal.aborted) return;
  await new Promise<void>((resolve) =>
    signal.addEventListener("abort", () => resolve(), { once: true }),
  );
}

const OFFLINE_RENAME_TIMEOUT_MS = 30_000;

/**
 * Rename a session no process is running: resume it with `--name` and close
 * once initialized. Claude appends the `custom-title` / `agent-name` records
 * itself, so the next resume picks the name up. No model turn runs.
 */
export async function renameClaudeSession(args: {
  sessionId: string;
  title: string;
  /** The session's working directory; read from its transcript when omitted. */
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}): Promise<void> {
  const env = args.env ?? process.env;
  const transcript = findClaudeTranscript({
    sessionId: args.sessionId,
    ...(args.cwd !== undefined ? { cwd: args.cwd } : {}),
    env,
  });
  if (!transcript) {
    throw new Error(`Claude session ${args.sessionId} was not found`);
  }
  const cwd = args.cwd ?? readClaudeTranscriptCwd({ transcript });
  if (!cwd) {
    throw new Error(`Claude session ${args.sessionId} has no recorded working directory`);
  }
  const timeoutMs = args.timeoutMs ?? OFFLINE_RENAME_TIMEOUT_MS;
  const promptEnd = new AbortController();
  const session = query({
    prompt: idleClaudePrompt(promptEnd.signal),
    options: {
      cwd,
      env,
      resume: args.sessionId,
      extraArgs: { name: args.title },
      initializeTimeoutMs: timeoutMs,
    },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const drain = async (): Promise<void> => {
    await session.initializationResult();
    promptEnd.abort();
    // The CLI exits once its input closes; its exit flushes the transcript.
    for await (const _message of session) {
      // Drain until exit.
    }
  };
  try {
    await Promise.race([
      drain(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Claude session rename timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
    promptEnd.abort();
    session.close();
  }
}
