import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ClaudeQueryOptions as Options } from "../claude-cli-query.js";
import type {
  ClaudeStreamMessage as SDKMessage,
  ClaudeUserInputMessage as SDKUserMessage,
} from "../claude-wire-types.js";

const mockQueryInstance = {
  applyFlagSettings: vi.fn(),
  close: vi.fn(),
  interrupt: vi.fn(),
  setModel: vi.fn(),
  setPermissionMode: vi.fn(),
  renameSession: vi.fn(),
  stopTask: vi.fn(),
  [Symbol.asyncIterator]: vi.fn(),
};
const { queryMock } = vi.hoisted(() => ({
  queryMock: vi.fn(),
}));

vi.mock("../claude-cli-query.js", () => ({
  query: queryMock,
}));

import {
  ClaudeCliSession as SdkSession,
  type ClaudeCliSessionOptions as SdkSessionOptions,
} from "../claude-cli-session.js";

const defaultOptions: SdkSessionOptions = {
  cwd: "/tmp/test",
  systemPrompt: "You are a test assistant.",
  allowBypassPermissions: false,
};

interface ClaudeQueryPromptCall {
  options: Options;
  prompt: AsyncIterable<SDKUserMessage>;
}

interface RejectSdkStreamArgs {
  error: Error;
}

function isClaudeQueryPromptCall(
  value: unknown,
): value is ClaudeQueryPromptCall {
  return (
    value !== null &&
    typeof value === "object" &&
    "options" in value &&
    "prompt" in value
  );
}

function getLatestQueryCall(): ClaudeQueryPromptCall {
  const latestCall = queryMock.mock.calls.at(-1)?.[0];
  if (!isClaudeQueryPromptCall(latestCall)) {
    throw new Error("Expected Claude Code query call");
  }
  return latestCall;
}

function getLatestPrompt(): AsyncIterable<SDKUserMessage> {
  return getLatestQueryCall().prompt;
}

function rejectSdkStream(args: RejectSdkStreamArgs): void {
  mockQueryInstance[Symbol.asyncIterator].mockReturnValue({
    next: vi.fn().mockRejectedValue(args.error),
    return: vi.fn().mockResolvedValue({ value: undefined, done: true }),
  });
}

function keepSdkStreamOpen(): void {
  mockQueryInstance[Symbol.asyncIterator].mockReturnValue({
    next: vi.fn(() => new Promise<IteratorResult<SDKMessage>>(() => {})),
    return: vi.fn().mockResolvedValue({ value: undefined, done: true }),
  });
}

function mockProcessUid(uid: number): void {
  if (process.getuid === undefined) {
    // Windows has no process.getuid to spy on; add one for this test only.
    process.getuid = () => uid;
    onTestFinished(() => {
      delete process.getuid;
    });
    return;
  }
  vi.spyOn(process, "getuid").mockReturnValue(uid);
}

function waitForAsyncWork(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("ClaudeCliSession", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryMock.mockImplementation(() => mockQueryInstance);
    mockQueryInstance.applyFlagSettings.mockResolvedValue(undefined);
    mockQueryInstance.setModel.mockResolvedValue(undefined);
    mockQueryInstance.setPermissionMode.mockResolvedValue(undefined);
    mockQueryInstance[Symbol.asyncIterator].mockReturnValue({
      next: vi.fn().mockResolvedValue({ value: undefined, done: true }),
      return: vi.fn().mockResolvedValue({ value: undefined, done: true }),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("starts with no session id", () => {
    const onMessage = vi.fn();
    const onDone = vi.fn();
    const session = new SdkSession(defaultOptions, onMessage, onDone);
    expect(session.getSessionId()).toBeUndefined();
  });

  it("applies model and mutable flag settings to the live query", async () => {
    keepSdkStreamOpen();
    const session = new SdkSession(defaultOptions, vi.fn(), vi.fn());
    session.start();

    await session.setModel("claude-sonnet-5");
    await session.applyMutableSettings({
      effort: "max",
      settings: {
        autoMemoryEnabled: false,
        enableWorkflows: true,
        effortLevel: "max",
        ultracode: false,
      },
    });

    expect(mockQueryInstance.setModel).toHaveBeenCalledWith("claude-sonnet-5");
    expect(mockQueryInstance.applyFlagSettings).toHaveBeenCalledWith({
      autoMemoryEnabled: false,
      enableWorkflows: true,
      effortLevel: "max",
      ultracode: false,
    });
    session.stop();
  });

  it("resolves pushed input after the CLI prompt iterator yields it", async () => {
    keepSdkStreamOpen();
    const session = new SdkSession(defaultOptions, vi.fn(), vi.fn());
    const promptId = "00000000-0000-0000-0000-000000000001";

    session.start();
    expect(session.canPushInput()).toBe(true);
    const consumed = session.pushInput("hello", promptId);
    let consumedResolved = false;
    void consumed.then(() => {
      consumedResolved = true;
    });
    await Promise.resolve();

    expect(consumedResolved).toBe(false);
    const result = await getLatestPrompt()[Symbol.asyncIterator]().next();
    expect(result.done).toBe(false);
    expect(result.value?.message.content).toBe("hello");
    expect(result.value?.uuid).toBe(promptId);
    await consumed;
    expect(consumedResolved).toBe(true);
    session.stop();
  });

  it("rejects queued input when the CLI input stream closes before consumption", async () => {
    const session = new SdkSession(defaultOptions, vi.fn(), vi.fn());
    const consumed = session.pushInput("hello");

    session.stop();
    expect(session.canPushInput()).toBe(false);

    await expect(consumed).rejects.toThrow(
      "Claude Code session stopped before input consumed",
    );
  });

  it("stopTask forwards to the live query and reports true", async () => {
    keepSdkStreamOpen();
    mockQueryInstance.stopTask.mockResolvedValue(undefined);
    const session = new SdkSession(defaultOptions, vi.fn(), vi.fn());
    session.start();
    await expect(session.stopTask("task-1")).resolves.toBe(true);
    expect(mockQueryInstance.stopTask).toHaveBeenCalledWith("task-1");
    session.stop();
  });

  it("stopTask propagates CLI rejections", async () => {
    keepSdkStreamOpen();
    mockQueryInstance.stopTask.mockRejectedValue(new Error("no such task"));
    const session = new SdkSession(defaultOptions, vi.fn(), vi.fn());
    session.start();
    await expect(session.stopTask("task-1")).rejects.toThrow("no such task");
    session.stop();
  });

  it("stopTask returns false without calling the CLI when no query is running", async () => {
    mockQueryInstance.stopTask.mockClear();
    const session = new SdkSession(defaultOptions, vi.fn(), vi.fn());
    await expect(session.stopTask("task-1")).resolves.toBe(false);
    expect(mockQueryInstance.stopTask).not.toHaveBeenCalled();
  });

  it("rename sends the title to the live query for its session", async () => {
    keepSdkStreamOpen();
    mockQueryInstance.renameSession.mockResolvedValue(undefined);
    const session = new SdkSession(
      { ...defaultOptions, sessionId: "session-rename" },
      vi.fn(),
      vi.fn(),
    );
    session.start();
    await expect(session.rename("Reviewer")).resolves.toBe(true);
    expect(mockQueryInstance.renameSession).toHaveBeenCalledWith("Reviewer");
    session.stop();
  });

  it("rename returns false without calling the CLI when no query is running", async () => {
    mockQueryInstance.renameSession.mockClear();
    const session = new SdkSession(defaultOptions, vi.fn(), vi.fn());
    await expect(session.rename("Reviewer")).resolves.toBe(false);
    expect(mockQueryInstance.renameSession).not.toHaveBeenCalled();
  });

  it("stop cleans up state", () => {
    const onMessage = vi.fn();
    const onDone = vi.fn();
    const session = new SdkSession(defaultOptions, onMessage, onDone);
    session.start();
    session.stop();
    expect(mockQueryInstance.close).toHaveBeenCalled();
  });

  it("waits for the CLI stream to finish during graceful close", async () => {
    let finishStream:
      | ((result: IteratorResult<SDKMessage>) => void)
      | undefined;
    const next = vi.fn(
      () =>
        new Promise<IteratorResult<SDKMessage>>((resolve) => {
          finishStream = resolve;
        }),
    );
    mockQueryInstance[Symbol.asyncIterator].mockReturnValue({
      next,
      return: vi.fn().mockResolvedValue({ value: undefined, done: true }),
    });
    const session = new SdkSession(defaultOptions, vi.fn(), vi.fn());

    session.start();
    const closePromise = session.closeGracefully(1_000);
    await Promise.resolve();

    expect(mockQueryInstance.close).not.toHaveBeenCalled();
    if (!finishStream) {
      throw new Error("Expected Claude Code stream to be pending");
    }
    finishStream({ value: undefined, done: true });
    await closePromise;

    expect(mockQueryInstance.close).not.toHaveBeenCalled();
  });

  it("forwards local plugins to the CLI without a skills allowlist", () => {
    const onMessage = vi.fn();
    const onDone = vi.fn();
    const session = new SdkSession(
      {
        ...defaultOptions,
        plugins: [{ type: "local", path: "/tmp/bb-skills" }],
      },
      onMessage,
      onDone,
    );

    session.start();

    expect(queryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          plugins: [{ type: "local", path: "/tmp/bb-skills" }],
        }),
      }),
    );
    expect(queryMock.mock.calls[0]?.[0]?.options).not.toHaveProperty("skills");
  });

  it("forwards a skills allowlist to the CLI, including an empty one", () => {
    for (const skills of [["review", "zcc-inbox"], []]) {
      queryMock.mockClear();
      new SdkSession({ ...defaultOptions, skills }, vi.fn(), vi.fn()).start();
      expect(queryMock.mock.calls[0]?.[0]?.options.skills).toEqual(skills);
    }
  });

  it("mirrors the Claude CLI settings cascade so user, project, and local settings all load", () => {
    const onMessage = vi.fn();
    const onDone = vi.fn();
    const session = new SdkSession(defaultOptions, onMessage, onDone);

    session.start();

    expect(queryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          settingSources: ["user", "project", "local"],
        }),
      }),
    );
  });

  it("passes an explicit settingSources override (automated sessions) instead of the cascade", () => {
    const session = new SdkSession(
      { ...defaultOptions, settingSources: [] },
      vi.fn(),
      vi.fn(),
    );

    session.start();

    expect(queryMock.mock.calls[0]?.[0]?.options?.settingSources).toEqual([]);
  });

  it("forwards max reasoning effort and thinking display to the CLI when configured", () => {
    const onMessage = vi.fn();
    const onDone = vi.fn();
    const session = new SdkSession(
      {
        ...defaultOptions,
        effort: "max",
        thinking: {
          type: "adaptive",
          display: "summarized",
        },
      },
      onMessage,
      onDone,
    );

    session.start();

    expect(queryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          effort: "max",
          thinking: {
            type: "adaptive",
            display: "summarized",
          },
        }),
      }),
    );
  });

  it("forwards an explicit Claude Code executable path to the CLI", () => {
    const onMessage = vi.fn();
    const onDone = vi.fn();
    const session = new SdkSession(
      {
        ...defaultOptions,
        pathToClaudeCodeExecutable: "/usr/local/bin/claude",
      },
      onMessage,
      onDone,
    );

    session.start();

    expect(queryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          pathToClaudeCodeExecutable: "/usr/local/bin/claude",
        }),
      }),
    );
  });

  it("passes non-bypass permission modes through without the dangerous skip flag", () => {
    const onMessage = vi.fn();
    const onDone = vi.fn();
    const session = new SdkSession(
      {
        ...defaultOptions,
        permissionMode: "dontAsk",
        disallowedTools: ["WebFetch"],
      },
      onMessage,
      onDone,
    );

    session.start();

    expect(queryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          permissionMode: "dontAsk",
          disallowedTools: ["WebFetch"],
        }),
      }),
    );
    expect(queryMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          allowDangerouslySkipPermissions: true,
        }),
      }),
    );
  });

  it("only enables dangerous permission skipping for bypass mode", () => {
    mockProcessUid(1000);
    const onMessage = vi.fn();
    const onDone = vi.fn();
    const session = new SdkSession(
      {
        ...defaultOptions,
        permissionMode: "bypassPermissions",
        allowBypassPermissions: true,
      },
      onMessage,
      onDone,
    );

    session.start();

    expect(queryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          permissionMode: "bypassPermissions",
          allowDangerouslySkipPermissions: true,
        }),
      }),
    );
  });

  it("does not send root-forbidden bypass flags when running as root", () => {
    mockProcessUid(0);
    const onMessage = vi.fn();
    const onDone = vi.fn();
    const session = new SdkSession(
      {
        ...defaultOptions,
        permissionMode: "bypassPermissions",
        allowBypassPermissions: true,
      },
      onMessage,
      onDone,
    );

    session.start();

    expect(queryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          permissionMode: "default",
        }),
      }),
    );
    expect(queryMock.mock.calls[0]?.[0]?.options).not.toHaveProperty(
      "allowDangerouslySkipPermissions",
    );
  });

  it("includes captured Claude stderr in CLI stream failures", async () => {
    rejectSdkStream({
      error: new Error("Claude Code process exited with code 1"),
    });
    const onMessage = vi.fn();
    const onDone = vi.fn();
    const session = new SdkSession(defaultOptions, onMessage, onDone);

    session.start();
    getLatestQueryCall().options.stderr?.(
      "--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons\n",
    );
    await waitForAsyncWork();

    const doneError = onDone.mock.calls[0]?.[0];
    if (!(doneError instanceof Error)) {
      throw new Error("Expected onDone to receive an Error");
    }
    expect(doneError.message).toContain(
      "Claude Code process exited with code 1",
    );
    expect(doneError.message).toContain("Claude Code stderr:");
    expect(doneError.message).toContain(
      "cannot be used with root/sudo privileges",
    );
  });

  it("forwards sandbox and hooks to the CLI when configured", () => {
    const onMessage = vi.fn();
    const onDone = vi.fn();
    const hooks: NonNullable<SdkSessionOptions["hooks"]> = {
      PreToolUse: [{ hooks: [vi.fn()] }],
    };
    const session = new SdkSession(
      {
        ...defaultOptions,
        additionalDirectories: ["/repo/.git/worktrees/bb13"],
        sandbox: {
          enabled: true,
          autoAllowBashIfSandboxed: true,
          allowUnsandboxedCommands: false,
        },
        hooks,
      },
      onMessage,
      onDone,
    );

    session.start();

    expect(queryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          additionalDirectories: ["/repo/.git/worktrees/bb13"],
          sandbox: {
            enabled: true,
            autoAllowBashIfSandboxed: true,
            allowUnsandboxedCommands: false,
          },
          hooks,
        }),
      }),
    );
  });

  it("keeps a renamed session's name when resuming it", () => {
    const configDir = mkdtempSync(path.join(tmpdir(), "claude-config-"));
    try {
      const project = path.join(configDir, "projects", "-tmp-test");
      mkdirSync(project, { recursive: true });
      writeFileSync(
        path.join(project, "session-1.jsonl"),
        `${JSON.stringify({ type: "agent-name", agentName: "Reviewer: docs" })}
`,
      );
      const extraArgs = { chrome: null };
      const env = { CLAUDE_CONFIG_DIR: configDir };
      new SdkSession({ ...defaultOptions, env, extraArgs }, vi.fn(), vi.fn()).start("session-1");
      expect(getLatestQueryCall().options.extraArgs).toEqual({ chrome: null, name: "Reviewer: docs" });

      new SdkSession({ ...defaultOptions, env, extraArgs }, vi.fn(), vi.fn()).start("session-2");
      expect(getLatestQueryCall().options.extraArgs).toEqual(extraArgs);
      new SdkSession({ ...defaultOptions, env }, vi.fn(), vi.fn()).start();
      expect(getLatestQueryCall().options.extraArgs).toBeUndefined();
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });
});

describe("Plan permission capabilities", () => {
  it.each([false, true])("keeps the authorized bypass capability in Plan mode (%s)", (allowBypassPermissions) => {
    queryMock.mockImplementation(() => mockQueryInstance);
    const session = new SdkSession({ ...defaultOptions, permissionMode: "plan", allowBypassPermissions }, vi.fn(), vi.fn());
    session.start();
    expect(getLatestQueryCall().options.permissionMode).toBe("plan");
    expect(getLatestQueryCall().options.allowDangerouslySkipPermissions === true).toBe(allowBypassPermissions && process.getuid?.() !== 0);
  });
  it("awaits sandbox updates and reports failure", async () => {
    keepSdkStreamOpen();
    queryMock.mockImplementation(() => mockQueryInstance);
    const session = new SdkSession(defaultOptions, vi.fn(), vi.fn());
    session.start();
    mockQueryInstance.applyFlagSettings.mockRejectedValueOnce(new Error("policy rejected"));
    await expect(session.applyPermissionSettings({ sandbox: { enabled: false }, permissions: { additionalDirectories: [] } })).rejects.toThrow("policy rejected");
    session.stop();
  });

  it("re-forks from the source until the forked session completes a turn", async () => {
    const result = { type: "result", subtype: "success", session_id: "fork-1", usage: {} };
    let emit: ((value: IteratorResult<SDKMessage>) => void) | null = null;
    mockQueryInstance[Symbol.asyncIterator].mockReturnValue({
      next: vi.fn(() => new Promise<IteratorResult<SDKMessage>>((resolve) => { emit = resolve; })),
      return: vi.fn().mockResolvedValue({ value: undefined, done: true }),
    });
    const options: SdkSessionOptions = {
      ...defaultOptions,
      sessionId: "fork-1",
      pendingFork: { sourceSessionId: "source-1", resumeSessionAt: "msg-7" },
    };
    const session = new SdkSession(options, vi.fn(), vi.fn());
    session.start("fork-1");
    expect(getLatestQueryCall().options).toMatchObject({
      resume: "source-1",
      forkSession: true,
      sessionId: "fork-1",
      resumeSessionAt: "msg-7",
    });
    await waitForAsyncWork();
    emit!({ value: result as SDKMessage, done: false });
    await waitForAsyncWork();
    expect(options.pendingFork).toBeUndefined();
    session.stop();

    const resumed = new SdkSession(options, vi.fn(), vi.fn());
    resumed.start("fork-1");
    expect(getLatestQueryCall().options).toMatchObject({ resume: "fork-1" });
    expect(getLatestQueryCall().options.forkSession).toBeUndefined();
    resumed.stop();
  });

  async function finishForkTurn(options: SdkSessionOptions, result: Record<string, unknown>): Promise<void> {
    let emit: ((value: IteratorResult<SDKMessage>) => void) | null = null;
    mockQueryInstance[Symbol.asyncIterator].mockReturnValue({
      next: vi.fn(() => new Promise<IteratorResult<SDKMessage>>((resolve) => { emit = resolve; })),
      return: vi.fn().mockResolvedValue({ value: undefined, done: true }),
    });
    const session = new SdkSession(options, vi.fn(), vi.fn());
    session.start("fork-1");
    await waitForAsyncWork();
    emit!({ value: result as SDKMessage, done: false });
    await waitForAsyncWork();
    session.stop();
  }

  it.each([
    ["an error subtype", { subtype: "error_during_execution", is_error: true }],
    ["a success subtype flagged is_error", { subtype: "success", is_error: true }],
  ])("keeps the pending fork after %s when the fork was not written", async (_label, fields) => {
    const configDir = mkdtempSync(path.join(tmpdir(), "zcc-fork-missing-"));
    onTestFinished(() => rmSync(configDir, { recursive: true, force: true }));
    const options: SdkSessionOptions = {
      ...defaultOptions,
      env: { CLAUDE_CONFIG_DIR: configDir },
      sessionId: "fork-1",
      pendingFork: { sourceSessionId: "source-1" },
    };
    await finishForkTurn(options, { type: "result", session_id: "fork-1", usage: {}, ...fields });
    expect(options.pendingFork).toEqual({ sourceSessionId: "source-1" });

    const retried = new SdkSession(options, vi.fn(), vi.fn());
    retried.start("fork-1");
    expect(getLatestQueryCall().options).toMatchObject({ resume: "source-1", forkSession: true, sessionId: "fork-1" });
    retried.stop();
  });

  it("clears the pending fork after an error result once the forked transcript exists", async () => {
    const configDir = mkdtempSync(path.join(tmpdir(), "zcc-fork-written-"));
    onTestFinished(() => rmSync(configDir, { recursive: true, force: true }));
    const projectDir = path.join(configDir, "projects", "-tmp-test");
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(path.join(projectDir, "fork-1.jsonl"), "{}\n");
    const options: SdkSessionOptions = {
      ...defaultOptions,
      env: { CLAUDE_CONFIG_DIR: configDir },
      sessionId: "fork-1",
      pendingFork: { sourceSessionId: "source-1" },
    };
    await finishForkTurn(options, { type: "result", subtype: "error_during_execution", is_error: true, session_id: "fork-1", usage: {} });
    expect(options.pendingFork).toBeUndefined();
  });

  it("forwards the recording hook only while provider I/O is recorded", () => {
    const session = new SdkSession(defaultOptions, vi.fn(), vi.fn());
    session.start();
    expect(getLatestQueryCall().options.onSpawn).toBeUndefined();
    session.stop();
  });
});
