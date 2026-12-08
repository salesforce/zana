import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildClaudeCliArgs,
  buildInitializeRequest,
  ClaudeCliConfigDir,
  ControlChannelMcpTransport,
  idleClaudePrompt,
  NdjsonLineSplitter,
  query,
  renameClaudeSession,
  type ClaudeQuery,
  toSpawnError,
  type ClaudeQueryOptions,
} from "../claude-cli-query.js";
import type {
  ClaudeStreamMessage,
  ClaudeUserInputMessage,
} from "../claude-wire-types.js";
import { MissingClaudeCliError } from "../missing-cli-error.js";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "__fixtures__");
const FAKE_CLI = path.join(FIXTURES, "fake-claude-cli.mjs");
const WIRE = path.join(FIXTURES, "cli-wire");
const posixOnly = process.platform === "win32" ? it.skip : it;

type Step = Record<string, unknown>;
type WireEntry = { dir: "stdin" | "stdout"; line: Record<string, unknown> };

let dir: string;
let executable: string;
let recordFile: string;

function readNdjson<T>(file: string): T[] {
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as T);
}

function recorded(): Array<Record<string, unknown>> {
  try {
    return readNdjson<Record<string, unknown>>(recordFile);
  } catch {
    return [];
  }
}

function fakeEnv(steps: Step[]): NodeJS.ProcessEnv {
  const script = path.join(dir, `script-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(script, JSON.stringify(steps));
  return {
    PATH: process.env.PATH,
    HOME: dir,
    CLAUDE_CONFIG_DIR: path.join(dir, "config"),
    FAKE_CLAUDE_SCRIPT: script,
    FAKE_CLAUDE_RECORD: recordFile,
  };
}

function baseOptions(steps: Step[], extra: Partial<ClaudeQueryOptions> = {}): ClaudeQueryOptions {
  return {
    cwd: dir,
    env: fakeEnv(steps),
    pathToClaudeCodeExecutable: executable,
    ...extra,
  };
}

/** A prompt the test feeds and ends on demand. */
function controllablePrompt(): {
  prompt: AsyncIterable<ClaudeUserInputMessage>;
  push: (text: string) => void;
  end: () => void;
} {
  const queue: ClaudeUserInputMessage[] = [];
  let wake: (() => void) | null = null;
  let done = false;
  return {
    prompt: {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          const next = queue.shift();
          if (next) {
            yield next;
            continue;
          }
          if (done) return;
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      },
    },
    push: (text) => {
      queue.push({
        type: "user",
        message: { role: "user", content: text },
        parent_tool_use_id: null,
        session_id: "",
      });
      wake?.();
    },
    end: () => {
      done = true;
      wake?.();
    },
  };
}

async function collect(session: ClaudeQuery): Promise<ClaudeStreamMessage[]> {
  const out: ClaudeStreamMessage[] = [];
  for await (const message of session) out.push(message);
  return out;
}

/** Drain the stream, closing input once a turn's result arrives. */
async function collectUntilResult(
  session: ClaudeQuery,
  input: { end: () => void },
): Promise<ClaudeStreamMessage[]> {
  const out: ClaudeStreamMessage[] = [];
  for await (const message of session) {
    out.push(message);
    if (message.type === "result") input.end();
  }
  return out;
}

const result = (sessionId = "s-1") => ({
  type: "result",
  subtype: "success",
  session_id: sessionId,
  usage: { input_tokens: 1, output_tokens: 1 },
});

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "zcc-fake-claude-"));
  recordFile = path.join(dir, "record.ndjson");
  executable = path.join(dir, "claude");
  writeFileSync(
    executable,
    `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CLI}" "$@"\n`,
  );
  chmodSync(executable, 0o755);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const noFiles = (): string => {
  throw new Error("no config file expected");
};

describe("buildClaudeCliArgs", () => {
  it("matches the argv recorded from the reference client for the same options", () => {
    const golden = JSON.parse(readFileSync(path.join(WIRE, "all-options.json"), "utf8")) as {
      argv: string[];
      initialize: Record<string, unknown>;
    };
    const instance = new McpServer({ name: "zz", version: "1.0.0" });
    const options: ClaudeQueryOptions = {
      cwd: "/workspace/work",
      model: "haiku",
      settingSources: ["user", "project", "local"],
      includePartialMessages: true,
      persistSession: true,
      systemPrompt: { type: "preset", preset: "claude_code", append: "APPENDED" },
      permissionMode: "acceptEdits",
      allowDangerouslySkipPermissions: true,
      mcpServers: {
        zz: { type: "sdk", name: "zz", instance },
        ext: { type: "stdio", command: "/bin/false", args: ["a"], env: { K: "v" } },
        web: { type: "http", url: "http://127.0.0.1:9/x" },
      },
      allowedTools: ["mcp__zz__zz_echo", "TodoWrite"],
      disallowedTools: ["WebFetch"],
      sandbox: {
        enabled: true,
        failIfUnavailable: false,
        autoAllowBashIfSandboxed: true,
        allowUnsandboxedCommands: true,
        network: { allowLocalBinding: true },
      },
      additionalDirectories: ["/workspace/plug"],
      effort: "high",
      thinking: { type: "adaptive", display: "summarized" },
      settings: { autoMemoryEnabled: false, enableWorkflows: true, ultracode: false },
      plugins: [{ type: "local", path: "/workspace/plug" }],
      skills: ["foo"],
      extraArgs: { chrome: null, name: "nm" },
      sessionId: "11111111-2222-4333-8444-555555555555",
      canUseTool: async () => ({ behavior: "allow" }),
      hooks: { PreToolUse: [{ hooks: [async () => ({})] }] },
    };
    // The reference client inlines both JSON configs; this client writes them
    // to private files and passes the paths, with the same JSON.
    const written = new Map<string, string>();
    const args = buildClaudeCliArgs(options, (name, json) => {
      written.set(name, json);
      return `<${name}>`;
    });
    const inlined = (flag: string) => golden.argv[golden.argv.indexOf(flag) + 1];
    expect(written.get("mcp-config.json")).toBe(inlined("--mcp-config"));
    expect(written.get("settings.json")).toBe(inlined("--settings"));
    expect(args).toEqual(golden.argv.map((arg, index) =>
      golden.argv[index - 1] === "--mcp-config" ? "<mcp-config.json>"
        : golden.argv[index - 1] === "--settings" ? "<settings.json>" : arg));
    expect(buildInitializeRequest(options).request).toEqual(golden.initialize);
  });

  it("maps resume, fork, persistence and turn limits", () => {
    const args = buildClaudeCliArgs({
      cwd: "/w",
      resume: "src",
      forkSession: true,
      resumeSessionAt: "msg-1",
      sessionId: "new",
      persistSession: false,
      maxTurns: 0,
      settingSources: [],
      thinking: { type: "disabled" },
    }, noFiles);
    expect(args).toEqual([
      "--output-format", "stream-json", "--verbose", "--input-format", "stream-json",
      "--thinking", "disabled", "--max-turns", "0", "--setting-sources=",
      "--resume", "src", "--fork-session", "--resume-session-at", "msg-1",
      "--session-id=new", "--no-session-persistence",
    ]);
    // A plain resume keeps its own id; --session-id would mint a new one.
    expect(buildClaudeCliArgs({ cwd: "/w", resume: "src", sessionId: "src" }, noFiles)).not.toContain(
      "--session-id=src",
    );
  });

  it("sends a string system prompt verbatim and omits an empty preset append", () => {
    expect(buildInitializeRequest({ cwd: "/w", systemPrompt: "Be brief." }).request).toEqual({
      subtype: "initialize",
      systemPrompt: "Be brief.",
    });
    expect(
      buildInitializeRequest({ cwd: "/w", systemPrompt: { type: "preset", preset: "claude_code" } })
        .request,
    ).toEqual({ subtype: "initialize" });
  });
});

describe("NdjsonLineSplitter", () => {
  it("joins chunked lines, flushes a trailing line, and reports oversize lines", () => {
    const lines: string[] = [];
    const oversize = vi.fn();
    const splitter = new NdjsonLineSplitter(8, (line) => lines.push(line), oversize);
    splitter.push('{"a"');
    splitter.push(":1}\n{");
    splitter.push('"b":2}');
    splitter.flush();
    expect(lines).toEqual(['{"a":1}', '{"b":2}']);
    splitter.push("123456789");
    expect(oversize).toHaveBeenCalledTimes(1);
    splitter.push("1234\n");
    splitter.push("12345");
    splitter.push("6789\n");
    expect(oversize).toHaveBeenCalledTimes(2);
    expect(lines).toEqual(['{"a":1}', '{"b":2}', "1234"]);
  });
});

describe("ControlChannelMcpTransport", () => {
  it("answers notifications immediately and requests with the server reply", async () => {
    const transport = new ControlChannelMcpTransport();
    const seen: unknown[] = [];
    transport.onmessage = (message) => {
      seen.push(message);
      const record = message as { id?: number; method?: string };
      if (record.id !== undefined) {
        void transport.send({ jsonrpc: "2.0", id: record.id, result: { ok: true } });
      }
    };
    await expect(transport.handle({ jsonrpc: "2.0", method: "notifications/initialized" })).resolves.toEqual({
      jsonrpc: "2.0",
      result: {},
      id: 0,
    });
    await expect(transport.handle({ jsonrpc: "2.0", id: 4, method: "tools/list" })).resolves.toEqual({
      jsonrpc: "2.0",
      id: 4,
      result: { ok: true },
    });
    // Server-initiated traffic has no return path and is dropped.
    await transport.send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
    expect(seen).toHaveLength(2);
  });

  it("rejects pending requests when closed", async () => {
    const transport = new ControlChannelMcpTransport();
    const onclose = vi.fn();
    transport.onclose = onclose;
    const pending = transport.handle({ jsonrpc: "2.0", id: 1, method: "tools/call" });
    await transport.close();
    await expect(pending).rejects.toThrow("MCP transport closed");
    await expect(transport.handle({ jsonrpc: "2.0", id: 2, method: "x" })).rejects.toThrow();
    expect(onclose).toHaveBeenCalledTimes(1);
  });
});

describe("query against a fake claude CLI", () => {
  it("throws MissingClaudeCliError synchronously when no executable resolves", () => {
    expect(() =>
      query({
        prompt: idleClaudePrompt(new AbortController().signal),
        options: { cwd: dir, env: { PATH: path.join(dir, "empty"), HOME: path.join(dir, "nohome") } },
      }),
    ).toThrow(MissingClaudeCliError);
  });

  posixOnly("reports a vanished executable as a missing CLI", async () => {
    const session = query({
      prompt: idleClaudePrompt(new AbortController().signal),
      options: { cwd: dir, pathToClaudeCodeExecutable: path.join(dir, "gone", "claude") },
    });
    await expect(collect(session)).rejects.toBeInstanceOf(MissingClaudeCliError);
    await expect(session.initializationResult()).rejects.toThrow();
  });

  posixOnly("replays a recorded tool turn and answers every CLI request like the reference client", async () => {
    const wire = readNdjson<WireEntry>(path.join(WIRE, "tool-turn.ndjson"));
    const steps: Step[] = [];
    const expectedReplies = new Map<string, Record<string, unknown>>();
    for (const entry of wire) {
      const line = entry.line as { type: string; request_id?: string; request?: { subtype: string }; response?: { request_id: string; response?: Record<string, unknown> } };
      if (entry.dir === "stdin") {
        if (line.type === "control_request" && line.request?.subtype === "initialize") steps.push({ expect: "initialize", silent: true });
        else if (line.type === "user") steps.push({ expect: "user" });
        else if (line.type === "control_response" && line.response) expectedReplies.set(line.response.request_id, line.response.response ?? {});
      } else if (line.type === "control_response") {
        // The initialize answer; the fake reuses the client's request id.
        steps.splice(steps.findIndex((step) => step.expect === "initialize"), 1, {
          expect: "initialize",
          response: line.response?.response,
        });
      } else if (line.type === "control_request") {
        steps.push({ request: line.request, requestId: line.request_id });
      } else {
        steps.push({ send: line });
      }
    }

    const instance = new McpServer({ name: "zz", version: "1.0.0" }, { capabilities: { tools: { listChanged: true } } });
    instance.server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: [{ name: "zz_echo", description: "echo text", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }],
    }));
    instance.server.setRequestHandler(CallToolRequestSchema, async (request) => ({
      content: [{ type: "text", text: `echo:${String(request.params.arguments?.text)}` }],
    }));
    const hookInputs: unknown[] = [];
    const canUseTool = vi.fn(async (_name: string, input: Record<string, unknown>) => ({
      behavior: "allow" as const,
      updatedInput: input,
    }));
    const input = controllablePrompt();
    const session = query({
      prompt: input.prompt,
      options: baseOptions(steps, {
        canUseTool,
        hooks: { PreToolUse: [{ hooks: [async (hookInput) => { hookInputs.push(hookInput); return {}; }] }] },
        mcpServers: { zz: { type: "sdk", name: "zz", instance } },
      }),
    });
    input.push("Run echo hi, then call zz_echo with x. Then say done.");
    const initialization = await session.initializationResult();
    expect(initialization.models.length).toBeGreaterThan(0);
    expect(initialization.account.email).toBe("user@example.com");

    const messages: ClaudeStreamMessage[] = [];
    for await (const message of session) {
      messages.push(message);
      if (message.type === "result") input.end();
    }
    expect(messages.map((message) => message.type)).toContain("assistant");
    expect(messages.find((message) => message.type === "result")).toMatchObject({ type: "result", subtype: "success" });
    expect(canUseTool).toHaveBeenCalledWith(
      "mcp__zz__zz_echo",
      { text: "x" },
      expect.objectContaining({ toolUseID: "toolu_bdrk_01VsJbdcAAY9sYF3brKfYw3h", displayName: "Zz Echo" }),
    );
    expect(hookInputs).toHaveLength(3);
    expect(hookInputs[0]).toMatchObject({ hook_event_name: "PreToolUse", tool_name: "Bash" });

    const replies = new Map(
      recorded()
        .filter((line) => line.type === "control_response")
        .map((line) => {
          const response = line.response as { request_id: string; response?: Record<string, unknown> };
          return [response.request_id, response.response ?? {}] as const;
        }),
    );
    for (const [requestId, expected] of expectedReplies) {
      const actual = replies.get(requestId);
      expect(actual, requestId).toBeDefined();
      const mcp = (expected as { mcp_response?: { result?: { tools?: Array<{ name: string }> } } }).mcp_response;
      if (mcp?.result?.tools) {
        // Schema rendering differs between MCP server libraries; the tool set must not.
        expect((actual as typeof expected & { mcp_response: typeof mcp }).mcp_response.result?.tools?.map((tool) => tool.name)).toEqual(
          mcp.result.tools.map((tool) => tool.name),
        );
      } else if (mcp?.result && "serverInfo" in mcp.result) {
        expect(actual).toMatchObject({ mcp_response: { jsonrpc: "2.0", id: 0, result: { serverInfo: { name: "zz" } } } });
      } else {
        expect(actual).toEqual(expected);
      }
    }
    const initRequest = recorded().find((line) => line.type === "control_request") as { request: unknown };
    expect(initRequest.request).toEqual({
      subtype: "initialize",
      hooks: { PreToolUse: [{ hookCallbackIds: ["hook_0"] }] },
      sdkMcpServers: ["zz"],
    });
    expect(recorded()[0]).toMatchObject({ entrypoint: "sdk-ts", argv: expect.arrayContaining(["--permission-prompt-tool", "stdio"]) });
  });

  posixOnly("round-trips every host control request with the recorded wire shape", async () => {
    const pairs = readNdjson<{ request: { request: Record<string, unknown> }; response: { response: { response?: Record<string, unknown> } } }>(
      path.join(WIRE, "control-requests.ndjson"),
    );
    const responseFor = (subtype: string) =>
      pairs.find((pair) => pair.request.request.subtype === subtype)?.response.response.response;
    const steps: Step[] = [
      ...["set_model", "set_permission_mode", "apply_flag_settings", "stop_task", "rename_session", "interrupt", "get_usage", "get_settings"].map(
        (subtype) => ({ respondControl: { subtype, response: responseFor(subtype) } }),
      ),
      { expect: "initialize" },
    ];
    const abort = new AbortController();
    const session = query({ prompt: idleClaudePrompt(abort.signal), options: baseOptions(steps) });
    await session.initializationResult();
    await session.setModel("sonnet");
    await session.setModel(undefined);
    await session.setPermissionMode("plan");
    await session.applyFlagSettings({ autoMemoryEnabled: true, enableWorkflows: false, effortLevel: "low", ultracode: false });
    await session.applyFlagSettings({ sandbox: { enabled: false }, permissions: { allow: ["Read"] } });
    await session.stopTask("nonexistent-task");
    await session.renameSession("New Title");
    await session.interrupt();
    await expect(session.getUsage()).resolves.toMatchObject({ rate_limits_available: false });
    await expect(session.getSettings()).resolves.toMatchObject({
      effective: { apiKeyHelper: "/usr/local/bin/key-helper" },
    });
    abort.abort();
    await collect(session);

    const sent = recorded()
      .filter((line) => line.type === "control_request")
      .map((line) => line.request as Record<string, unknown>)
      .filter((request) => request.subtype !== "initialize");
    const golden = pairs.map((pair) => pair.request.request);
    expect(sent).toEqual(golden);
  });

  posixOnly("streams messages, skips non-protocol lines, and ends stdin only after the last turn's result", async () => {
    const stderr = vi.fn();
    const steps: Step[] = [
      { expect: "initialize" },
      { expect: "user" },
      { raw: "not json at all\n" },
      { raw: '{"no_type":true}\n' },
      { send: { type: "keep_alive" } },
      { send: { type: "system", subtype: "init", session_id: "s-1" } },
      { sleepMs: 50 },
      { request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" }, tool_use_id: "tu-1" } },
      { send: result() },
    ];
    const input = controllablePrompt();
    const canUseTool = vi.fn(async () => ({ behavior: "deny" as const, message: "no", interrupt: true }));
    const session = query({ prompt: input.prompt, options: baseOptions(steps, { stderr, canUseTool }) });
    input.push("hello");
    // Input ends while the turn is still running; its permission request must still be answerable.
    setTimeout(() => input.end(), 10);
    const messages = await collect(session);
    expect(messages.map((message) => message.type)).toEqual(["system", "result"]);
    expect(stderr.mock.calls.map(([text]) => text).join("")).toContain("ignored non-protocol stdout line: not json");
    const reply = recorded().find((line) => line.type === "control_response") as { response: { response: unknown } };
    expect(reply.response.response).toEqual({ behavior: "deny", message: "no", interrupt: true, toolUseID: "tu-1" });
  });

  posixOnly("treats a non-zero exit after the final result and host-closed input as a normal shutdown", async () => {
    const input = controllablePrompt();
    const steps: Step[] = [
      { expect: "initialize" },
      { expect: "user" },
      { send: { ...result(), subtype: "error_during_execution", is_error: true } },
      { exitOnStdinEnd: 1 },
    ];
    const session = query({ prompt: input.prompt, options: baseOptions(steps) });
    input.push("count");
    await expect(collectUntilResult(session, input)).resolves.toHaveLength(1);
  });

  posixOnly("still fails a non-zero exit while a turn is running", async () => {
    const input = controllablePrompt();
    const session = query({
      prompt: input.prompt,
      options: baseOptions([{ expect: "initialize" }, { expect: "user" }, { exit: 1 }]),
    });
    input.push("hello");
    input.end();
    await expect(collect(session)).rejects.toThrow("exited with code 1");
  });

  posixOnly("answers unknown control requests and handler failures with an error response", async () => {
    const steps: Step[] = [
      { expect: "initialize" },
      { request: { subtype: "elicitation", message: "?" } },
      { request: { subtype: "can_use_tool", tool_name: "Bash", input: {}, tool_use_id: "tu-2" } },
      { request: { subtype: "hook_callback", callback_id: "hook_9", input: { hook_event_name: "Stop" } } },
      { request: { subtype: "mcp_message", server_name: "missing", message: { jsonrpc: "2.0", id: 1, method: "tools/list" } } },
      { request: { subtype: "can_use_tool", tool_name: "Bash" } },
      { send: result() },
    ];
    const input = controllablePrompt();
    const session = query({ prompt: input.prompt, options: baseOptions(steps) });
    await collectUntilResult(session, input);
    const errors = recorded()
      .filter((line) => line.type === "control_response")
      .map((line) => (line.response as { subtype: string; error?: string }));
    expect(errors.every((response) => response.subtype === "error")).toBe(true);
    expect(errors.map((response) => response.error)).toEqual([
      "Unsupported control request: elicitation",
      "No tool permission handler is registered",
      "Unknown hook callback: hook_9",
      "Unknown MCP server: missing",
      expect.stringContaining("tool_use_id"),
    ]);
  });

  posixOnly("suppresses the reply to a request the CLI cancelled and aborts its handler", async () => {
    let signal: AbortSignal | undefined;
    const steps: Step[] = [
      { expect: "initialize" },
      { request: { subtype: "can_use_tool", tool_name: "Bash", input: {}, tool_use_id: "tu-3" }, requestId: "r-cancel", cancelAfterMs: 30 },
      { sleepMs: 120 },
      { send: result() },
    ];
    const input = controllablePrompt();
    const session = query({
      prompt: input.prompt,
      options: baseOptions(steps, {
        canUseTool: (_name, _input, options) => {
          signal = options.signal;
          return new Promise((resolve) => setTimeout(() => resolve({ behavior: "allow" }), 80));
        },
      }),
    });
    await collectUntilResult(session, input);
    expect(signal?.aborted).toBe(true);
    expect(recorded().some((line) => line.type === "control_response")).toBe(false);
  });

  posixOnly("times out a control request the CLI never answers", async () => {
    const steps: Step[] = [{ respondControl: { subtype: "set_model", silent: true } }, { expect: "initialize" }];
    const abort = new AbortController();
    const session = query({ prompt: idleClaudePrompt(abort.signal), options: baseOptions(steps, { controlRequestTimeoutMs: 100 }) });
    await session.initializationResult();
    await expect(session.setModel("x")).rejects.toThrow("Claude Code did not answer set_model within 100ms");
    abort.abort();
    await collect(session);
  });

  posixOnly("surfaces a control error response as a rejection", async () => {
    const steps: Step[] = [{ respondControl: { subtype: "stop_task", error: "no such task" } }, { expect: "initialize" }];
    const abort = new AbortController();
    const session = query({ prompt: idleClaudePrompt(abort.signal), options: baseOptions(steps) });
    await session.initializationResult();
    await expect(session.stopTask("t")).rejects.toThrow("no such task");
    abort.abort();
    await collect(session);
  });

  posixOnly("rejects in-flight requests and fails the stream when the CLI exits mid-request", async () => {
    const stderr = vi.fn();
    const steps: Step[] = [
      { respondControl: { subtype: "set_permission_mode", exit: 3 } },
      { expect: "initialize" },
      { stderr: "fatal: boom\n" },
    ];
    const abort = new AbortController();
    const session = query({ prompt: idleClaudePrompt(abort.signal), options: baseOptions(steps, { stderr }) });
    await session.initializationResult();
    await expect(session.setPermissionMode("plan")).rejects.toThrow(
      "Claude Code process exited with code 3 before answering set_permission_mode",
    );
    await expect(collect(session)).rejects.toThrow("Claude Code process exited with code 3");
    expect(stderr.mock.calls.map(([text]) => text).join("")).toContain("fatal: boom");
    await expect(session.interrupt()).rejects.toThrow("not running");
  });

  posixOnly("fails the session when initialize never completes", async () => {
    const abort = new AbortController();
    const session = query({
      prompt: idleClaudePrompt(abort.signal),
      options: baseOptions([{ expect: "initialize", silent: true }], { initializeTimeoutMs: 100 }),
    });
    await expect(session.initializationResult()).rejects.toThrow("did not answer initialize within 100ms");
    await expect(collect(session)).rejects.toThrow("initialize");
  });

  posixOnly("kills the CLI and fails on an oversized stdout line", async () => {
    const steps: Step[] = [{ expect: "initialize" }, { rawRepeat: { char: "x", count: 4096 } }, { hang: true }];
    const abort = new AbortController();
    const session = query({ prompt: idleClaudePrompt(abort.signal), options: baseOptions(steps, { maxStdoutLineChars: 1024 }) });
    await expect(collect(session)).rejects.toThrow("over 1024 characters");
  });

  posixOnly("closes quietly on host close, even when the CLI ignores SIGTERM", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    try {
      const steps: Step[] = [{ expect: "initialize" }, { hang: true }];
      const session = query({ prompt: idleClaudePrompt(new AbortController().signal), options: baseOptions(steps) });
      await session.initializationResult();
      const done = collect(session);
      session.close();
      session.close();
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(done).resolves.toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  posixOnly("closes when the abort controller fires", async () => {
    const controller = new AbortController();
    const session = query({
      prompt: idleClaudePrompt(new AbortController().signal),
      options: baseOptions([{ expect: "initialize" }], { abortController: controller }),
    });
    await session.initializationResult();
    controller.abort();
    await expect(collect(session)).resolves.toEqual([]);
  });

  posixOnly("fails the stream when the input iterable throws", async () => {
    const session = query({
      prompt: {
        // eslint-disable-next-line require-yield
        async *[Symbol.asyncIterator]() {
          throw new Error("input broke");
        },
      },
      options: baseOptions([{ expect: "initialize" }, { hang: true }]),
    });
    await expect(collect(session)).rejects.toThrow("Claude input stream failed: input broke");
  });
});

describe("private CLI config files", () => {
  const SECRET = "sk-test-secret-value";
  const secretOptions = (): Partial<ClaudeQueryOptions> => ({
    mcpServers: {
      ext: { type: "stdio", command: "/bin/false", env: { API_TOKEN: SECRET } },
      web: { type: "http", url: "http://127.0.0.1:9/x", headers: { Authorization: `Bearer ${SECRET}` } },
    },
    settings: { env: { ANTHROPIC_API_KEY: SECRET }, apiKeyHelper: `/bin/echo ${SECRET}` } as never,
  });
  let root: string;
  beforeEach(() => {
    root = path.join(dir, "config-root");
    mkdirSync(root);
  });

  posixOnly("passes MCP config and settings as private files and removes them on exit", async () => {
    const abort = new AbortController();
    const session = query({
      prompt: idleClaudePrompt(abort.signal),
      options: baseOptions([{ expect: "initialize" }], { ...secretOptions(), configDirRoot: root }),
    });
    await session.initializationResult();
    const [privateDir] = readdirSync(root);
    expect(privateDir).toMatch(/^zcc-claude-cli-/u);
    expect(statSync(path.join(root, privateDir!)).mode & 0o777).toBe(0o700);
    const start = recorded()[0] as { argv: string[]; configFiles: Record<string, { path: string; mode: number; json: unknown }> };
    expect(start.argv.join(" ")).not.toContain(SECRET);
    expect(start.configFiles["--mcp-config"]).toMatchObject({
      path: path.join(root, privateDir!, "mcp-config.json"),
      mode: 0o600,
      json: { mcpServers: { ext: { env: { API_TOKEN: SECRET } }, web: { headers: { Authorization: `Bearer ${SECRET}` } } } },
    });
    expect(start.configFiles["--settings"]).toMatchObject({
      path: path.join(root, privateDir!, "settings.json"),
      mode: 0o600,
      json: { env: { ANTHROPIC_API_KEY: SECRET } },
    });
    abort.abort();
    await collect(session);
    expect(readdirSync(root)).toEqual([]);
  });

  posixOnly("removes the files when the host aborts the query", async () => {
    const controller = new AbortController();
    const session = query({
      prompt: idleClaudePrompt(new AbortController().signal),
      options: baseOptions([{ expect: "initialize" }], { ...secretOptions(), configDirRoot: root, abortController: controller }),
    });
    await session.initializationResult();
    expect(readdirSync(root)).toHaveLength(1);
    controller.abort();
    await collect(session);
    expect(readdirSync(root)).toEqual([]);
  });

  posixOnly("removes the files when the executable fails to spawn", async () => {
    const session = query({
      prompt: idleClaudePrompt(new AbortController().signal),
      options: { cwd: dir, ...secretOptions(), configDirRoot: root, pathToClaudeCodeExecutable: path.join(dir, "gone", "claude") },
    });
    await expect(collect(session)).rejects.toBeInstanceOf(MissingClaudeCliError);
    expect(readdirSync(root)).toEqual([]);
  });

  it("removes the files when spawn throws synchronously", () => {
    expect(() => query({
      prompt: idleClaudePrompt(new AbortController().signal),
      options: { cwd: "bad\0cwd", ...secretOptions(), configDirRoot: root, pathToClaudeCodeExecutable: executable },
    })).toThrow();
    expect(readdirSync(root)).toEqual([]);
  });

  it("starts nothing when the private directory cannot be created", () => {
    expect(() => query({
      prompt: idleClaudePrompt(new AbortController().signal),
      options: { cwd: dir, ...secretOptions(), configDirRoot: path.join(dir, "missing-root"), pathToClaudeCodeExecutable: executable },
    })).toThrow(/ENOENT/u);
    expect(recorded()).toEqual([]);
  });

  it("creates the directory lazily and disposes idempotently", () => {
    const configDir = new ClaudeCliConfigDir(root);
    expect(configDir.path).toBeUndefined();
    configDir.dispose();
    const file = configDir.write("settings.json", "{}");
    expect(readFileSync(file, "utf8")).toBe("{}");
    expect(() => configDir.write("settings.json", "{}")).toThrow(/EEXIST/u);
    configDir.dispose();
    configDir.dispose();
    expect(configDir.path).toBeUndefined();
    expect(readdirSync(root)).toEqual([]);
  });
});

describe("toSpawnError", () => {
  const coded = (code: string) => Object.assign(new Error(`spawn ${code}`), { code });

  it("maps a missing CLI and an unstartable one to the not-installed error", () => {
    expect(toSpawnError(coded("ENOENT"), "claude")).toBeInstanceOf(MissingClaudeCliError);
    for (const code of ["EINVAL", "EACCES"]) {
      const mapped = toSpawnError(coded(code), "C:\\npm\\claude.cmd") as Error;
      expect(mapped).toBeInstanceOf(MissingClaudeCliError);
      expect(mapped.message).toContain(`could not start it (${code})`);
      expect(mapped.message).toContain("ZCC_CLAUDE_CODE_EXECUTABLE");
      expect(mapped.message).toContain("C:\\npm\\claude.cmd");
    }
  });

  it("passes other failures through", () => {
    const other = coded("EPERM");
    expect(toSpawnError(other, "claude")).toBe(other);
    expect(toSpawnError("text", "claude")).toBe("text");
  });
});

describe("renameClaudeSession", () => {
  function writeTranscript(sessionId: string, cwd: string): string {
    const projects = path.join(dir, "config", "projects", "-elsewhere");
    mkdirSync(projects, { recursive: true });
    const file = path.join(projects, `${sessionId}.jsonl`);
    writeFileSync(file, `${JSON.stringify({ type: "user", cwd, sessionId })}\n`);
    return file;
  }

  posixOnly("resumes the session with --name in its recorded cwd and waits for exit", async () => {
    writeTranscript("abc-123", dir);
    const env = fakeEnv([{ expect: "initialize" }]);
    await renameClaudeSession({
      sessionId: "abc-123",
      title: "Reviewer",
      env: { ...env, ZCC_CLAUDE_CODE_EXECUTABLE: executable },
    });
    const [start] = recorded();
    expect(start).toMatchObject({ argv: expect.arrayContaining(["--resume", "abc-123", "--name", "Reviewer"]) });
    expect(realpathSync(String(start?.cwd))).toBe(realpathSync(dir));
    expect(recorded().some((line) => line.type === "user")).toBe(false);
  });

  it("rejects unknown and unsafe session ids without spawning", async () => {
    const env = { CLAUDE_CONFIG_DIR: path.join(dir, "config"), ZCC_CLAUDE_CODE_EXECUTABLE: executable };
    await expect(renameClaudeSession({ sessionId: "missing", title: "x", env })).rejects.toThrow("was not found");
    await expect(renameClaudeSession({ sessionId: "../../etc/passwd", title: "x", env })).rejects.toThrow("was not found");
    expect(recorded()).toEqual([]);
  });

  it("rejects a transcript with no recorded cwd", async () => {
    const projects = path.join(dir, "config", "projects", "-p");
    mkdirSync(projects, { recursive: true });
    writeFileSync(path.join(projects, "nocwd.jsonl"), '{"type":"summary"}\n');
    await expect(
      renameClaudeSession({ sessionId: "nocwd", title: "x", env: { CLAUDE_CONFIG_DIR: path.join(dir, "config") } }),
    ).rejects.toThrow("no recorded working directory");
  });

  posixOnly("times out a CLI that never initializes", async () => {
    writeTranscript("slow-1", dir);
    const env = fakeEnv([{ expect: "initialize", silent: true }, { hang: true }]);
    await expect(
      renameClaudeSession({ sessionId: "slow-1", title: "x", env: { ...env, ZCC_CLAUDE_CODE_EXECUTABLE: executable }, timeoutMs: 150 }),
    ).rejects.toThrow(/timed out|initialize/);
  });
});
