import {
  query,
  type ClaudeQuery,
  type ClaudeQueryOptions,
} from "./claude-cli-query.js";
import type {
  ClaudeCanUseTool,
  ClaudeEffort,
  ClaudeHooks,
  ClaudeLocalPlugin,
  ClaudeMcpServerConfig,
  ClaudeSandboxSettings,
  ClaudeSettings,
  ClaudeSettingSource,
  ClaudeStreamMessage,
  ClaudeSystemPrompt,
  ClaudeThinkingConfig,
  ClaudeUserInputMessage,
} from "./claude-wire-types.js";
import {
  experimental_isProviderBridgeRecording,
  experimental_recordProviderChildIo,
} from "@zana-ai/zcc-plugin-sdk/provider-bridge";
import type { ClaudePermissionMode } from "../interactive-contract.js";
import {
  isMissingClaudeCliMessage,
  missingClaudeCliGuidance,
  translateMissingClaudeCliError,
} from "./missing-cli-error.js";
import { findClaudeTranscript, readResumeSessionName } from "./session-name.js";

/**
 * A fork Claude has not persisted yet. The CLI writes the forked transcript
 * only once a turn runs, so every start before then re-forks from the source.
 */
export interface ClaudePendingFork {
  sourceSessionId: string;
  resumeSessionAt?: string;
}

export interface ClaudeCliSessionOptions {
  cwd: string;
  systemPrompt: ClaudeSystemPrompt;
  model?: string;
  additionalDirectories?: readonly string[];
  effort?: ClaudeEffort;
  sessionId?: string;
  permissionMode?: ClaudePermissionMode;
  allowBypassPermissions: boolean;
  sandbox?: ClaudeSandboxSettings;
  hooks?: ClaudeHooks;
  mcpServers?: Record<string, ClaudeMcpServerConfig>;
  allowedTools?: string[];
  disallowedTools?: string[];
  canUseTool?: ClaudeCanUseTool;
  env?: NodeJS.ProcessEnv;
  /** Resolved `claude` executable; resolved from env/PATH at start when absent. */
  pathToClaudeCodeExecutable?: string;
  plugins?: ClaudeLocalPlugin[];
  skills?: string[];
  thinking?: ClaudeThinkingConfig;
  settings?: ClaudeSettings;
  /** Defaults to the full user/project/local cascade; automated sessions pass `[]`. */
  settingSources?: ClaudeSettingSource[];
  extraArgs?: Record<string, string | null>;
  pendingFork?: ClaudePendingFork;
  recordThreadId?: () => string;
}

export type ClaudeReasoningEffort = ClaudeEffort;

export type ClaudeMutableFlagSettings = {
  autoMemoryEnabled: boolean;
  enableWorkflows: boolean;
  effortLevel?: ClaudeReasoningEffort;
  ultracode: boolean;
};

type ClaudeCliSessionMessageHandler = (message: ClaudeStreamMessage) => void;
type ClaudeCliSessionDoneHandler = (error?: unknown) => void;

interface QueuedClaudeInputMessage {
  message: ClaudeUserInputMessage;
  rejectConsumed: (error: Error) => void;
  resolveConsumed: () => void;
}

interface CliPermissionOptions {
  allowDangerouslySkipPermissions?: true;
  permissionMode: ClaudePermissionMode;
}

interface BuildPermissionOptionsArgs {
  allowBypassPermissions: boolean;
  permissionMode: ClaudePermissionMode | undefined;
}

interface AppendBoundedTextArgs {
  chunk: string;
  current: string;
}

interface BuildDoneErrorMessageArgs {
  error: unknown;
  stderrTail: string;
}

const STDERR_TAIL_MAX_CHARS = 4_000;

export function isBypassPermissionsAvailable(): boolean {
  return process.getuid?.() !== 0;
}

function appendBoundedText(args: AppendBoundedTextArgs): string {
  const next = `${args.current}${args.chunk}`;
  if (next.length <= STDERR_TAIL_MAX_CHARS) {
    return next;
  }
  return next.slice(next.length - STDERR_TAIL_MAX_CHARS);
}

function getErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return isMissingClaudeCliMessage(message)
    ? missingClaudeCliGuidance()
    : message;
}

function buildDoneErrorMessage(args: BuildDoneErrorMessageArgs): string {
  const errorMessage = getErrorMessage(args.error);
  const stderrTail = args.stderrTail.trim();
  if (stderrTail.length === 0 || errorMessage.includes(stderrTail)) {
    return errorMessage;
  }
  return `${errorMessage}\n\nClaude Code stderr:\n${stderrTail}`;
}

function buildPermissionOptions(
  args: BuildPermissionOptionsArgs,
): CliPermissionOptions {
  const permissionMode = args.permissionMode ?? "default";
  if (!args.allowBypassPermissions) {
    return { permissionMode };
  }

  if (!isBypassPermissionsAvailable()) {
    return {
      permissionMode:
        permissionMode === "bypassPermissions" ? "default" : permissionMode,
    };
  }

  return {
    permissionMode,
    allowDangerouslySkipPermissions: true,
  };
}

export class ClaudeCliSession {
  private query: ClaudeQuery | undefined;
  private sessionId: string | undefined;
  private inputResolve:
    | ((value: IteratorResult<ClaudeUserInputMessage>) => void)
    | null = null;
  private readonly inputQueue: QueuedClaudeInputMessage[] = [];
  private inputDone = false;
  private readonly abortController = new AbortController();
  private readonly completion: Promise<void>;
  private complete: (() => void) | null = null;
  private stderrTail = "";

  constructor(
    private readonly options: ClaudeCliSessionOptions,
    private readonly onMessage: ClaudeCliSessionMessageHandler,
    private readonly onDone: ClaudeCliSessionDoneHandler,
  ) {
    this.completion = new Promise((resolve) => {
      this.complete = resolve;
    });
  }

  getSessionId(): string | undefined {
    return this.sessionId;
  }

  canPushInput(): boolean {
    return !this.inputDone;
  }

  async setPermissionMode(mode: ClaudePermissionMode): Promise<void> {
    await this.query?.setPermissionMode(mode);
    this.options.permissionMode = mode;
  }

  async applyPermissionSettings(settings: Pick<ClaudeSettings, "sandbox" | "permissions">): Promise<void> {
    await this.query?.applyFlagSettings(settings);
  }

  /** False when the query is not running, so there is nothing to stop. */
  async stopTask(taskId: string): Promise<boolean> {
    if (this.query === undefined) return false;
    await this.query.stopTask(taskId);
    return true;
  }

  /**
   * False when the query is not running; the caller then renames the
   * transcript instead. A live process keeps its title in memory and would
   * overwrite a transcript-only rename, so it has to be told directly.
   */
  async rename(title: string): Promise<boolean> {
    if (this.query === undefined) return false;
    // `rename_session` with source "host" is recorded as a user rename.
    await this.query.renameSession(title);
    return true;
  }

  async setModel(model: string | undefined): Promise<void> {
    await this.query?.setModel(model);
    this.options.model = model;
  }

  async applyMutableSettings(args: {
    effort: ClaudeReasoningEffort | undefined;
    settings: ClaudeMutableFlagSettings;
  }): Promise<void> {
    await this.query?.applyFlagSettings(args.settings);
    this.options.effort = args.effort;
    const { effortLevel: _effortLevel, ...sessionSettings } = args.settings;
    const currentSettings =
      typeof this.options.settings === "object" ? this.options.settings : {};
    this.options.settings = {
      ...currentSettings,
      ...sessionSettings,
    };
  }

  start(resumeSessionId?: string): void {
    if (resumeSessionId) {
      this.sessionId = resumeSessionId;
    } else if (this.options.sessionId) {
      this.sessionId = this.options.sessionId;
    }

    this.stderrTail = "";
    const permissionOptions = buildPermissionOptions({
      allowBypassPermissions: this.options.allowBypassPermissions,
      permissionMode: this.options.permissionMode,
    });
    const onStderr = (data: string): void => {
      this.stderrTail = appendBoundedText({
        current: this.stderrTail,
        chunk: data,
      });
    };
    const recordThreadId = this.options.recordThreadId;
    const env = this.options.env ?? process.env;
    const pendingFork =
      resumeSessionId !== undefined &&
      this.options.pendingFork !== undefined &&
      resumeSessionId === this.options.sessionId
        ? this.options.pendingFork
        : undefined;
    const resumeName = resumeSessionId && !pendingFork
      ? readResumeSessionName({
          sessionId: resumeSessionId,
          cwd: this.options.cwd,
          env,
        })
      : undefined;
    const extraArgs = resumeName
      ? { ...this.options.extraArgs, name: resumeName }
      : this.options.extraArgs;
    const queryOptions: ClaudeQueryOptions = {
      abortController: this.abortController,
      cwd: this.options.cwd,
      systemPrompt: this.options.systemPrompt,
      ...permissionOptions,
      ...(experimental_isProviderBridgeRecording()
        ? {
            onSpawn: (child) =>
              experimental_recordProviderChildIo(child, {
                threadId: recordThreadId?.() ?? null,
              }),
          }
        : {}),
      includePartialMessages: true,
      settingSources: this.options.settingSources ?? [
        "user",
        "project",
        "local",
      ],
      persistSession: true,
      env,
      stderr: onStderr,
      // Resolved again at spawn when absent, so a CLI installed after the
      // thread was configured is still found.
      ...(this.options.pathToClaudeCodeExecutable
        ? { pathToClaudeCodeExecutable: this.options.pathToClaudeCodeExecutable }
        : {}),
      ...(this.options.mcpServers
        ? { mcpServers: this.options.mcpServers }
        : {}),
      ...(this.options.allowedTools
        ? { allowedTools: this.options.allowedTools }
        : {}),
      ...(this.options.disallowedTools
        ? { disallowedTools: this.options.disallowedTools }
        : {}),
      ...(this.options.canUseTool
        ? { canUseTool: this.options.canUseTool }
        : {}),
      ...(this.options.sandbox ? { sandbox: this.options.sandbox } : {}),
      ...(this.options.hooks ? { hooks: this.options.hooks } : {}),
      ...(pendingFork
        ? {
            resume: pendingFork.sourceSessionId,
            forkSession: true,
            sessionId: resumeSessionId,
            ...(pendingFork.resumeSessionAt !== undefined
              ? { resumeSessionAt: pendingFork.resumeSessionAt }
              : {}),
          }
        : resumeSessionId
          ? { resume: resumeSessionId }
          : {}),
      ...(!resumeSessionId && this.options.sessionId
        ? { sessionId: this.options.sessionId }
        : {}),
      ...(this.options.model ? { model: this.options.model } : {}),
      ...(this.options.additionalDirectories
        ? { additionalDirectories: [...this.options.additionalDirectories] }
        : {}),
      ...(this.options.effort ? { effort: this.options.effort } : {}),
      ...(this.options.plugins ? { plugins: this.options.plugins } : {}),
      ...(this.options.skills ? { skills: this.options.skills } : {}),
      ...(this.options.thinking ? { thinking: this.options.thinking } : {}),
      ...(this.options.settings ? { settings: this.options.settings } : {}),
      ...(extraArgs ? { extraArgs } : {}),
    };

    try {
      this.query = query({
        prompt: this.createInputIterable(),
        options: queryOptions,
      });
    } catch (error) {
      throw translateMissingClaudeCliError(error);
    }

    void this.consumeStream();
  }

  pushInput(
    text: string,
    promptId?: string,
  ): Promise<void> {
    const message: ClaudeUserInputMessage = {
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
      session_id: this.sessionId ?? "",
      ...(promptId !== undefined ? { uuid: promptId } : {}),
    };

    if (this.inputDone) {
      return Promise.reject(new Error("Claude Code input stream is closed"));
    }

    let resolveConsumed = (): void => {};
    let rejectConsumed = (_error: Error): void => {};
    const consumed = new Promise<void>((resolve, reject) => {
      resolveConsumed = resolve;
      rejectConsumed = reject;
    });

    if (this.inputResolve) {
      const resolve = this.inputResolve;
      this.inputResolve = null;
      resolve({ value: message, done: false });
      resolveConsumed();
      return consumed;
    }

    this.inputQueue.push({
      message,
      rejectConsumed,
      resolveConsumed,
    });
    return consumed;
  }

  stop(): void {
    this.inputDone = true;
    this.rejectQueuedInputs("Claude Code session stopped before input consumed");
    this.resolveInputDone();
    this.abortController.abort();
    this.query?.close();
    this.query = undefined;
  }

  async closeGracefully(timeoutMs: number): Promise<void> {
    this.inputDone = true;
    this.rejectQueuedInputs("Claude Code session closed before input consumed");
    this.resolveInputDone();

    if (!this.query) {
      return;
    }

    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.completion,
        new Promise<void>((_, reject) => {
          timeout = setTimeout(() => {
            reject(
              new Error(
                `Claude Code session did not close within ${timeoutMs}ms`,
              ),
            );
          }, timeoutMs);
        }),
      ]);
    } catch {
      this.stop();
    } finally {
      if (timeout) {
        clearTimeout(timeout);
      }
    }
  }

  private createInputIterable(): AsyncIterable<ClaudeUserInputMessage> {
    const self = this;
    return {
      [Symbol.asyncIterator]() {
        return {
          async next(): Promise<IteratorResult<ClaudeUserInputMessage>> {
            if (self.inputQueue.length > 0) {
              const queued = self.inputQueue.shift();
              if (!queued) {
                return { value: undefined, done: true };
              }
              queued.resolveConsumed();
              return { value: queued.message, done: false };
            }
            if (self.inputDone) {
              return { value: undefined, done: true };
            }
            return new Promise<IteratorResult<ClaudeUserInputMessage>>((resolve) => {
              self.inputResolve = resolve;
            });
          },
          async return(): Promise<IteratorResult<ClaudeUserInputMessage>> {
            self.inputDone = true;
            self.rejectQueuedInputs(
              "Claude Code input iterator closed before input consumed",
            );
            self.resolveInputDone();
            return { value: undefined, done: true };
          },
        };
      },
    };
  }

  private resolveInputDone(): void {
    if (!this.inputResolve) return;
    const resolve = this.inputResolve;
    this.inputResolve = null;
    resolve({ value: undefined, done: true });
  }

  private rejectQueuedInputs(message: string): void {
    const error = new Error(message);
    while (this.inputQueue.length > 0) {
      const queued = this.inputQueue.shift();
      if (!queued) {
        return;
      }
      queued.rejectConsumed(error);
    }
  }

  private async consumeStream(): Promise<void> {
    const q = this.query;
    if (!q) return;

    try {
      for await (const message of q) {
        this.captureSessionId(message);
        if (message.type === "result" && this.forkPersisted(message)) {
          delete this.options.pendingFork;
        }
        this.onMessage(message);
      }
      this.onDone();
    } catch (error) {
      this.onDone(
        new Error(
          buildDoneErrorMessage({
            error,
            stderrTail: this.stderrTail,
          }),
        ),
      );
    } finally {
      this.inputDone = true;
      this.rejectQueuedInputs("Claude Code stream ended before input consumed");
      this.resolveInputDone();
      this.query = undefined;
      if (this.complete) {
        this.complete();
        this.complete = null;
      }
    }
  }

  /**
   * Whether the forked transcript now exists, so the next start resumes it
   * instead of forking again. An error result (auth failure, error during
   * execution) can land before the CLI wrote the fork; then keep re-forking.
   */
  private forkPersisted(
    message: { subtype?: unknown; is_error?: unknown },
  ): boolean {
    if (this.options.pendingFork === undefined) return false;
    if (message.subtype === "success" && message.is_error !== true) return true;
    const sessionId = this.options.sessionId;
    return (
      sessionId !== undefined &&
      findClaudeTranscript({
        sessionId,
        cwd: this.options.cwd,
        env: this.options.env ?? process.env,
      }) !== undefined
    );
  }

  private captureSessionId(message: ClaudeStreamMessage): void {
    const { session_id } = message;
    const providerThreadId = session_id?.trim() ?? "";
    if (providerThreadId.length > 0) {
      this.sessionId = providerThreadId;
    }
  }
}
