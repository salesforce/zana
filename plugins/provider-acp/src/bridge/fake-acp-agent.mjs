#!/usr/bin/env node

/**
 * Scripted fake ACP agent for bridge tests.
 *
 * Speaks just enough of the Agent Client Protocol to exercise the bridge:
 * initialize/session lifecycle, streamed message chunks, permission requests,
 * client fs writes, cancellation, and (env-gated) session/load support.
 *
 * Env knobs (passed by tests through thread/start envVars):
 * - FAKE_ACP_LOAD_SESSION=1  → advertise + accept session/load
 * - FAKE_ACP_FAIL_LOAD=1     → advertise session/load, then fail it
 * - FAKE_ACP_FORK_SESSION=1  → advertise + accept session/fork
 * - FAKE_ACP_FORK_LOG        → write the session/fork params as JSON
 * - FAKE_ACP_FORK_REUSE_SOURCE_ID=1
 *                            → return the source session id from session/fork
 * - FAKE_ACP_USAGE_ON_LOAD=1 → report context usage during session/load
 * - FAKE_ACP_USAGE_SESSION_ID
 *                            → override the usage notification session id
 * - FAKE_ACP_MODEL_LINES     → stdout for the agent's `--list-models` mode
 * - FAKE_ACP_MODEL_LIST_STDERR
 *                            → make `--list-models` fail with this stderr
 * - FAKE_ACP_MODEL_CONFIG=1  → advertise a model configOptions select
 * - FAKE_ACP_MODELS_FIELD=1  → advertise legacy ACP models state
 * - FAKE_ACP_THOUGHT_LEVEL_CONFIG=1
 *                            → advertise per-model effort configOptions
 * - FAKE_ACP_UNMAPPED_REASONING_CONFIG=1
 *                            → advertise unmapped thought_level values
 * - FAKE_ACP_ACCEPT_NATIVE_REASONING=1
 *                            → accept reasoning_effort config updates without
 *                              advertising a thought_level config option
 * - FAKE_ACP_MODE_OPTIONS    → comma-separated `value:Name` pairs overriding the
 *                              default build/plan `mode` configOptions (lets a
 *                              spec advertise a made-up agent as a session mode)
 * - FAKE_ACP_SET_CONFIG_MODEL_ERROR=1
 *                            → fail session/set_config_option for model values
 * - FAKE_ACP_SET_CONFIG_FAST_ERROR=1
 *                            → fail session/set_config_option for Fast values
 * - FAKE_ACP_EMPTY_MODEL_RESULT=1
 *                            → answer model setters with an empty result
 * - FAKE_ACP_IGNORE_MODEL_SET=1
 *                            → acknowledge model setters with the unchanged
 *                              state, leaving the selected model in place
 * - FAKE_ACP_SET_CONFIG_EFFORT_ERROR=1|<model>
 *                            → fail session/set_config_option for effort values
 *                              (only while <model> is selected, when given)
 * - FAKE_ACP_CURSOR_PARAMETERIZED_MODELS=1
 *                            → mirror Cursor compatibility-vs-parameterized
 *                              model/config-option responses
 * - FAKE_ACP_INITIAL_FAST    → set the initial Fast mode value
 * - FAKE_ACP_REQUEST_LOG     → append each client request as JSON
 * - FAKE_ACP_HANG_MODEL_SWITCH=1
 *                            → never reply to model set_config_option / set_model
 * - FAKE_ACP_DEFAULT_EFFORTS → comma-separated thought_level values for fake/default
 * - FAKE_ACP_SESSION_READY_FILE
 *                            → written when session/new succeeds
 * - FAKE_ACP_MODEL_COUNT=<n> → pad the catalog to n reasoning-capable models
 *                              (exercises large-catalog reasoning discovery)
 * - FAKE_ACP_AUTH_METHODS    → comma-separated auth method ids to advertise;
 *                              session creation requires authenticate first
 * - FAKE_ACP_CURSOR_LOGIN_MISSING=1 → cursor_login needs a browser login
 * - FAKE_ACP_BROWSER_LOG    → record unwanted browser login attempts
 * - FAKE_ACP_AUTH_ERROR     → fail authenticate with this message
 * - FAKE_ACP_WRITE_PATH      → target path for the "write-file" prompt
 * - FAKE_ACP_SCRIPT          → JSON reply played when a prompt contains its
 *                              `match`: { match, steps: [{ say } | { pause } |
 *                              { write: { path, content, title? } }] }; `say`
 *                              streams word by word, `write` is a client fs
 *                              write (relative paths resolve against the cwd);
 *                              `{ tool: { name, arguments, capture? } }` calls a
 *                              zcc tool through the bridge's HTTP MCP server
 *                              (needs FAKE_ACP_HTTP_MCP=1). `capture` maps a
 *                              variable to a regex whose first match in the
 *                              result fills `{{variable}}` in later steps,
 *                              including later turns of the same process
 * - FAKE_ACP_LAUNCH_LOG      → append one line per process launch (used to
 *                              count model-discovery spawns in cache/TTL tests)
 * - FAKE_ACP_PROMPT_LOG      → append one JSON-encoded prompt text per request
 * - FAKE_ACP_PROMPT_PREFIX   → select the last prefixed line as the scripted
 *                              command, ignoring injected host instructions
 * - FAKE_ACP_REPLAY_INSTRUCTION_ECHO=1
 *                            → emit the prompt text as the first
 *                              agent_message_chunk (Mastra Code echo), then
 *                              "Hi."
 * - FAKE_ACP_PERMISSION_BARE → `1`: request permission with an empty toolCall;
 *                              `locations`: toolCall with only file locations
 * - FAKE_ACP_PROMPT_ERROR=1  → reject every session/prompt request
 * - FAKE_ACP_COMPACT_STOP_REASON
 *                            → stop reason returned for /compact
 */

import { createInterface } from "node:readline";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const failLoad = process.env.FAKE_ACP_FAIL_LOAD === "1";
const loadSession = process.env.FAKE_ACP_LOAD_SESSION === "1" || failLoad;
const forkSession = process.env.FAKE_ACP_FORK_SESSION === "1";
const forkReuseSourceId = process.env.FAKE_ACP_FORK_REUSE_SOURCE_ID === "1";
const usageOnLoad = process.env.FAKE_ACP_USAGE_ON_LOAD === "1";
const usageSessionId = process.env.FAKE_ACP_USAGE_SESSION_ID;
const modelConfig = process.env.FAKE_ACP_MODEL_CONFIG === "1";
const modelsField = process.env.FAKE_ACP_MODELS_FIELD === "1";
const thoughtLevelConfig = process.env.FAKE_ACP_THOUGHT_LEVEL_CONFIG === "1";
const unmappedReasoningConfig =
  process.env.FAKE_ACP_UNMAPPED_REASONING_CONFIG === "1";
const acceptNativeReasoning =
  process.env.FAKE_ACP_ACCEPT_NATIVE_REASONING === "1";
const setConfigModelError = process.env.FAKE_ACP_SET_CONFIG_MODEL_ERROR === "1";
const setConfigFastError = process.env.FAKE_ACP_SET_CONFIG_FAST_ERROR === "1";
const emptyModelResult = process.env.FAKE_ACP_EMPTY_MODEL_RESULT === "1";
const ignoreModelSet = process.env.FAKE_ACP_IGNORE_MODEL_SET === "1";
const setConfigEffortError = process.env.FAKE_ACP_SET_CONFIG_EFFORT_ERROR;
const modeConfig = process.env.FAKE_ACP_MODE_CONFIG === "1";
const modeOptions = (process.env.FAKE_ACP_MODE_OPTIONS ?? "build:Build,plan:Plan")
  .split(",")
  .map((pair) => pair.trim())
  .filter(Boolean)
  .map((pair) => {
    const [value, name] = pair.split(":");
    return { value, name: name ?? value };
  });
const cursorParameterizedModels =
  process.env.FAKE_ACP_CURSOR_PARAMETERIZED_MODELS === "1";
const requestLog = process.env.FAKE_ACP_REQUEST_LOG;
const hangModelSwitch = process.env.FAKE_ACP_HANG_MODEL_SWITCH === "1";
const hangInitialize = process.env.FAKE_ACP_HANG_INITIALIZE === "1";
const defaultEfforts = (process.env.FAKE_ACP_DEFAULT_EFFORTS ?? "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);
const authMethods = (process.env.FAKE_ACP_AUTH_METHODS ?? "")
  .split(",")
  .map((method) => method.trim())
  .filter(Boolean);
// `--list-models` is the agent's own model-list mode: the bridge derives its
// list command from the launch spec's agent binary plus `modelCli.listArgs`,
// so a list command can only ever be this binary.
if (process.argv.includes("--list-models")) {
  if (process.env.FAKE_ACP_MODEL_LIST_STDERR) {
    process.stderr.write(`${process.env.FAKE_ACP_MODEL_LIST_STDERR}\n`);
    process.exit(1);
  }
  process.stdout.write(`${process.env.FAKE_ACP_MODEL_LINES ?? ""}\n`);
  process.exit(0);
}

const sessionId = `fake-sess-${process.pid}`;
const fakeModels = [
  { value: "fake/default", name: "Fake Default" },
  { value: "fake/strong", name: "Fake Strong" },
];

let activePromptId = null;
let nextAgentRequestId = 1000;
let selectedModel = "fake/default";
let selectedEffort = "none";
let selectedFast = process.env.FAKE_ACP_INITIAL_FAST ?? "false";
let selectedMode = modeOptions[0]?.value ?? "build";
let clientSupportsParameterizedModels = false;
let authenticatedMethod = null;
let activeSessionId = sessionId;
const pendingClientRequests = new Map();
let currentMcpServers = [];

const effortsByModel = new Map([
  ["fake/strong", ["none", "low", "medium", "high", "xhigh"]],
]);
if (defaultEfforts.length > 0) {
  effortsByModel.set("fake/default", defaultEfforts);
}

const modelCount = Number(process.env.FAKE_ACP_MODEL_COUNT ?? "0");
for (let i = fakeModels.length; i < modelCount; i += 1) {
  const value = `fake/gen-${i}`;
  fakeModels.push({ value, name: `Fake Gen ${i}` });
  effortsByModel.set(value, ["low", "medium", "high"]);
}

process.on("SIGTERM", () => {
  if (process.env.FAKE_ACP_SIGNAL_FILE) {
    writeFileSync(process.env.FAKE_ACP_SIGNAL_FILE, "SIGTERM\n");
  }
  process.exit(0);
});

if (process.env.FAKE_ACP_READY_FILE) {
  writeFileSync(process.env.FAKE_ACP_READY_FILE, "ready\n");
}

if (process.env.FAKE_ACP_LAUNCH_LOG) {
  appendFileSync(process.env.FAKE_ACP_LAUNCH_LOG, `launch ${process.pid}\n`);
}

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function notifyUpdate(update, targetSessionId = activeSessionId) {
  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: targetSessionId, update },
  });
}

function messageChunk(text) {
  return {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
  };
}

function effortOptionForModel(model) {
  if (unmappedReasoningConfig) {
    return {
      id: "effort",
      name: "Effort",
      category: "thought_level",
      type: "select",
      currentValue: "smart",
      options: [{ value: "smart" }, { value: "fast" }],
    };
  }
  const efforts = thoughtLevelConfig ? effortsByModel.get(model) : undefined;
  if (!efforts) {
    return undefined;
  }
  if (!efforts.includes(selectedEffort)) {
    selectedEffort = efforts[0];
  }
  return {
    id: "effort",
    name: "Effort",
    category: "thought_level",
    type: "select",
    currentValue: selectedEffort,
    options: efforts.map((value) => ({ value })),
  };
}

function cursorModelOptions() {
  return clientSupportsParameterizedModels
    ? [
        { value: "default", name: "Auto" },
        { value: "composer-2.5", name: "Composer 2.5" },
        { value: "grok-4.6", name: "Cursor Grok 4.6" },
        { value: "grok-4.5", name: "Cursor Grok 4.5" },
        { value: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
      ]
    : [
        { value: "default[]", name: "Auto" },
        {
          value: "composer-2.5[fast=true]",
          name: "composer-2.5",
        },
        {
          value: "grok-4.6[effort=high,fast=true]",
          name: "grok-4.6",
        },
        {
          value: "grok-4.5[effort=high,fast=true]",
          name: "grok-4.5",
        },
      ];
}

function cursorConfigOptions() {
  const models = cursorModelOptions();
  if (!models.some((model) => model.value === selectedModel)) {
    selectedModel = models[0].value;
  }
  const options = [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: selectedModel,
      options: models,
    },
  ];
  if (
    clientSupportsParameterizedModels &&
    (selectedModel.startsWith("grok-") || selectedModel === "claude-sonnet-4-6")
  ) {
    options.push(
      {
        id: "effort",
        name: "Effort",
        category: "thought_level",
        type: "select",
        currentValue: selectedEffort,
        options: ["low", "medium", "high", "xhigh"].map((value) => ({
          value,
        })),
      },
      {
        id: "fast",
        name: "Fast",
        category: "model_config",
        type: "select",
        currentValue: selectedFast,
        options: [{ value: "false" }, { value: "true" }],
      },
    );
  }
  return options;
}

function configOptions() {
  if (cursorParameterizedModels) {
    return cursorConfigOptions();
  }
  const options = [];
  if (modelConfig) {
    options.push(
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: selectedModel,
        options: fakeModels,
      },
    );
  }
  if (modeConfig) {
    options.push({
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: selectedMode,
      options: modeOptions,
    });
  }
  const effort = effortOptionForModel(selectedModel);
  if (effort) {
    options.push(effort);
  }
  return options.length > 0 ? options : undefined;
}

function configState() {
  const state = {};
  const options = configOptions();
  if (options !== undefined) {
    state.configOptions = options;
  }
  if (cursorParameterizedModels) {
    const availableModels = cursorModelOptions();
    state.models = {
      currentModelId: selectedModel,
      availableModels: availableModels.map((model) => ({
        modelId: model.value,
        name: model.name,
      })),
    };
  } else if (modelsField) {
    state.models = {
      currentModelId: selectedModel,
      availableModels: fakeModels.map((model) => ({
        modelId: model.value,
        name: model.name,
      })),
    };
  }
  return state;
}

function requireAuthenticated(message) {
  if (authMethods.length === 0 || authenticatedMethod !== null) {
    return true;
  }
  send({
    jsonrpc: "2.0",
    id: message.id,
    error: { code: -32001, message: "Authentication required" },
  });
  return false;
}

function requestClient(method, params) {
  nextAgentRequestId += 1;
  const id = nextAgentRequestId;
  return new Promise((resolve, reject) => {
    pendingClientRequests.set(id, { resolve, reject });
    send({ jsonrpc: "2.0", id, method, params });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function promptText(prompt) {
  const text = (Array.isArray(prompt) ? prompt : [])
    .filter((block) => block && block.type === "text")
    .map((block) => block.text)
    .join("\n");
  const prefix = process.env.FAKE_ACP_PROMPT_PREFIX;
  if (!prefix) return text;
  const command = text.split("\n").findLast((line) => line.startsWith(prefix));
  return command?.slice(prefix.length) ?? "fixture ready";
}

function scriptedSteps(text) {
  const file = process.env.FAKE_ACP_SCRIPT;
  if (!file || !existsSync(file)) return null;
  const script = JSON.parse(readFileSync(file, "utf8"));
  return text.includes(script.match) ? script.steps : null;
}

/** Replace `{{name}}` in every string of a step with a captured value. */
function fillScriptVars(value, vars) {
  if (typeof value === "string") {
    return value.replace(/\{\{(\w+)\}\}/g, (match, name) => vars[name] ?? match);
  }
  if (Array.isArray(value)) return value.map((item) => fillScriptVars(item, vars));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fillScriptVars(item, vars)]));
  }
  return value;
}

/** A zcc tool call over the bridge's HTTP MCP server, as a real agent makes one. */
async function callScriptTool(name, args) {
  const server = currentMcpServers.find((entry) => entry?.type === "http" && typeof entry.url === "string");
  if (!server) return { text: "no HTTP MCP server", isError: true };
  const headers = Object.fromEntries((server.headers ?? []).map((header) => [header.name, header.value]));
  const response = await fetch(server.url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: `script-${name}`, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = await response.json().catch(() => ({}));
  const text = (body.result?.content ?? []).map((item) => item?.text ?? "").join("\n");
  return { text: text || body.error?.message || `HTTP ${response.status}`, isError: !response.ok || !!body.error || body.result?.isError === true };
}

// Captured script values last for the agent process, so a later turn can
// refer to what an earlier one created.
const scriptVars = {};

async function playScript(steps) {
  let writes = 0;
  let tools = 0;
  const vars = scriptVars;
  for (const raw of steps) {
    const step = fillScriptVars(raw, vars);
    if (step.pause) await sleep(step.pause);
    if (step.say) {
      for (const word of step.say.split(/(?<= )/)) {
        notifyUpdate(messageChunk(word));
        await sleep(step.wordMs ?? 30);
      }
    }
    if (step.write) {
      const toolCallId = `script-write-${++writes}`;
      const path = resolve(step.write.path);
      notifyUpdate({
        sessionUpdate: "tool_call",
        toolCallId,
        title: step.write.title ?? `Write ${step.write.path}`,
        kind: "edit",
        status: "in_progress",
        locations: [{ path }],
      });
      let status = "completed";
      try {
        await requestClient("fs/write_text_file", {
          sessionId: activeSessionId,
          path,
          content: step.write.content,
        });
      } catch {
        status = "failed";
      }
      notifyUpdate({ sessionUpdate: "tool_call_update", toolCallId, status });
    }
    if (step.tool) {
      const toolCallId = `script-tool-${++tools}`;
      notifyUpdate({
        sessionUpdate: "tool_call",
        toolCallId,
        title: `MCP: ${step.tool.name}`,
        kind: "other",
        status: "pending",
        rawInput: step.tool.arguments ?? {},
      });
      const result = await callScriptTool(step.tool.name, step.tool.arguments ?? {});
      for (const [name, pattern] of Object.entries(step.tool.capture ?? {})) {
        const match = result.text.match(new RegExp(pattern));
        if (match) vars[name] = match[1] ?? match[0];
      }
      notifyUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: result.isError ? "failed" : "completed",
        content: [{ type: "content", content: { type: "text", text: result.text } }],
      });
    }
  }
}

function captureMcpServers(message) {
  currentMcpServers = Array.isArray(message.params?.mcpServers)
    ? message.params.mcpServers
    : [];
}

// FAKE_ACP_PERMISSION_BARE: `1` requests permission with an empty toolCall;
// `locations` sends a toolCall carrying only file locations.
function permissionToolCall() {
  const bare = process.env.FAKE_ACP_PERMISSION_BARE;
  if (bare === "1") return {};
  if (bare === "locations") {
    return { locations: [{ path: "/tmp/scratch/file.txt", line: 3 }] };
  }
  return {
    toolCallId: "perm-tool-1",
    title: "Run rm",
    kind: "execute",
    rawInput: { command: "rm -rf /tmp/scratch" },
  };
}

async function handlePrompt(message) {
  activePromptId = message.id;
  const text = promptText(message.params?.prompt);
  if (process.env.FAKE_ACP_PROMPT_LOG) {
    appendFileSync(
      process.env.FAKE_ACP_PROMPT_LOG,
      `${JSON.stringify(text)}\n`,
    );
  }

  if (process.env.FAKE_ACP_PROMPT_ERROR === "1") {
    activePromptId = null;
    send({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32000, message: "Fake prompt failure" },
    });
    return;
  }

  const script = scriptedSteps(text);
  if (script) {
    await playScript(script);
  } else if (process.env.FAKE_ACP_REPLAY_INSTRUCTION_ECHO === "1") {
    notifyUpdate(messageChunk(text));
    notifyUpdate(messageChunk("Hi."));
  } else if (text === "/compact") {
    // OpenCode treats this exact prompt as a provider-local control.
  } else if (text.includes("announce-mcp-tool")) {
    notifyUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "mcp-tool-1",
      title: "MCP: tool",
      kind: "other",
      status: "pending",
    });
    return;
  } else if (text.includes("request-permission")) {
    notifyUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "perm-tool-1",
      title: "Run rm",
      kind: "execute",
      status: "pending",
      rawInput: { command: "rm -rf /tmp/scratch" },
    });
    let outcome = "cancelled";
    try {
      const result = await requestClient("session/request_permission", {
        sessionId: activeSessionId,
        toolCall: permissionToolCall(),
        options: [
          { optionId: "yes", name: "Allow", kind: "allow_once" },
          { optionId: "always", name: "Always allow", kind: "allow_always" },
          { optionId: "no", name: "Deny", kind: "reject_once" },
        ],
      });
      outcome =
        result?.outcome?.outcome === "selected"
          ? result.outcome.optionId
          : "cancelled";
    } catch {
      outcome = "error";
    }
    notifyUpdate(messageChunk(`permission:${outcome}`));
  } else if (text.includes("write-file")) {
    try {
      await requestClient("fs/write_text_file", {
        sessionId: activeSessionId,
        path: process.env.FAKE_ACP_WRITE_PATH,
        content: "hello from agent\n",
      });
      notifyUpdate(messageChunk("write:ok"));
    } catch {
      notifyUpdate(messageChunk("write:denied"));
    }
  } else if (text.includes("echo-permission-env")) {
    notifyUpdate(messageChunk(`permission:${process.env.OPENCODE_PERMISSION ?? "unset"}`));
  } else if (text.includes("echo-argv")) {
    // Lets bridge tests assert the launch args (e.g. the --model pin).
    notifyUpdate(messageChunk(`argv:${process.argv.slice(2).join(" ")}`));
  } else if (text.includes("echo-selected-model")) {
    notifyUpdate(messageChunk(`selected-model:${selectedModel}`));
  } else if (text.includes("echo-selected-mode")) {
    notifyUpdate(messageChunk(`selected-mode:${selectedMode}`));
  } else if (text.includes("echo-selected-effort")) {
    notifyUpdate(messageChunk(`selected-effort:${selectedEffort}`));
  } else if (text.includes("echo-selected-fast")) {
    notifyUpdate(messageChunk(`selected-fast:${selectedFast}`));
  } else if (text.includes("echo-auth-method")) {
    notifyUpdate(messageChunk(`auth-method:${authenticatedMethod ?? "none"}`));
  } else if (text.includes("echo-electron-run-as-node")) {
    notifyUpdate(
      messageChunk(
        `electron-run-as-node:${process.env.ELECTRON_RUN_AS_NODE ?? "missing"}`,
      ),
    );
  } else if (text.includes("echo-mcp-servers")) {
    const names = currentMcpServers
      .map((server) => server?.name)
      .filter((name) => typeof name === "string")
      .join(",");
    notifyUpdate(messageChunk(`mcp-servers:${names}`));
  } else if (text.includes("echo-mcp-server-config")) {
    notifyUpdate(
      messageChunk(`mcp-server-config:${JSON.stringify(currentMcpServers)}`),
    );
  // Explicit echo-* probes win over the bare hang/die/slow keywords: injected
  // instructions can contain those substrings ("changing", "studied").
  } else if (text.includes("hang")) {
    // Stay pending until the client sends session/cancel.
    return;
  } else if (text.includes("die")) {
    process.exit(7);
  } else if (text.includes("slow")) {
    notifyUpdate(messageChunk(`echo:${text}`));
    await sleep(300);
  } else {
    notifyUpdate(messageChunk(`echo:${text}`));
  }

  if (activePromptId === message.id) {
    activePromptId = null;
    const stopReason =
      text === "/compact"
        ? (process.env.FAKE_ACP_COMPACT_STOP_REASON ?? "end_turn")
        : "end_turn";
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: { stopReason },
    });
  }
}

async function handleMessage(message) {
  if (requestLog) {
    appendFileSync(requestLog, `${JSON.stringify(message)}\n`);
  }
  switch (message.method) {
    case "initialize":
      if (hangInitialize) {
        return;
      }
      if (cursorParameterizedModels) {
        clientSupportsParameterizedModels =
          message.params?.clientCapabilities?._meta
            ?.parameterizedModelPicker === true;
        selectedModel = clientSupportsParameterizedModels
          ? "default"
          : "default[]";
      }
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession,
            ...(process.env.FAKE_ACP_HTTP_MCP === "1"
              ? { mcpCapabilities: { http: true } }
              : {}),
            promptCapabilities: { image: false },
            ...(forkSession || process.env.FAKE_ACP_ADDITIONAL_DIRECTORIES
              ? { sessionCapabilities: {
                  ...(forkSession ? {fork:{}} : {}),
                  ...(process.env.FAKE_ACP_ADDITIONAL_DIRECTORIES ? {additionalDirectories: process.env.FAKE_ACP_ADDITIONAL_DIRECTORIES === "null" ? null : {}} : {}),
                } }
              : {}),
          },
          ...(authMethods.length > 0
            ? { authMethods: authMethods.map((id) => ({ id })) }
            : {}),
        },
      });
      return;
    case "authenticate": {
      const methodId = message.params?.methodId;
      if (process.env.FAKE_ACP_AUTH_ERROR) {
        send({ jsonrpc: "2.0", id: message.id, error: { code: -32602, message: process.env.FAKE_ACP_AUTH_ERROR } });
        return;
      }
      if (!authMethods.includes(methodId)) {
        send({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32602, message: `unsupported auth: ${methodId}` },
        });
        return;
      }
      if (methodId === "xai.api_key" && !process.env.XAI_API_KEY) {
        send({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32001, message: "XAI_API_KEY is required" },
        });
        return;
      }
      if (methodId === "cursor_login" && process.env.FAKE_ACP_CURSOR_LOGIN_MISSING === "1") {
        // Cursor ignores _meta.headless. Its browser helper checks this env var.
        if (process.env.NO_OPEN_BROWSER) {
          send({ jsonrpc: "2.0", id: message.id, error: { code: -32602, message: "Invalid params", data: { message: "Failed to open browser for login. Please visit: https://example.test/login" } } });
          return;
        }
        if (process.env.FAKE_ACP_BROWSER_LOG) writeFileSync(process.env.FAKE_ACP_BROWSER_LOG, "opened\n");
      }
      authenticatedMethod = methodId;
      send({ jsonrpc: "2.0", id: message.id, result: null });
      return;
    }
    case "session/new":
      if (!requireAuthenticated(message)) {
        return;
      }
      activeSessionId = sessionId;
      captureMcpServers(message);
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          sessionId: activeSessionId,
          ...configState(),
        },
      });
      if (process.env.FAKE_ACP_SESSION_READY_FILE) {
        writeFileSync(process.env.FAKE_ACP_SESSION_READY_FILE, "ready\n");
      }
      return;
    case "session/load":
      if (!requireAuthenticated(message)) {
        return;
      }
      if (loadSession) {
        captureMcpServers(message);
        if (usageOnLoad) {
          notifyUpdate(
            { sessionUpdate: "usage_update", used: 24_000, size: 128_000 },
            usageSessionId ?? message.params?.sessionId,
          );
        }
        if (failLoad) {
          send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32000, message: "session/load failed" },
          });
        } else {
          activeSessionId = message.params?.sessionId;
          send({ jsonrpc: "2.0", id: message.id, result: configState() });
        }
      } else {
        send({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: "session/load is not supported" },
        });
      }
      return;
    case "session/fork":
      if (!requireAuthenticated(message)) {
        return;
      }
      if (!forkSession) {
        send({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: "session/fork is not supported" },
        });
        return;
      }
      if (process.env.FAKE_ACP_FORK_LOG) {
        writeFileSync(
          process.env.FAKE_ACP_FORK_LOG,
          JSON.stringify(message.params),
        );
      }
      activeSessionId = forkReuseSourceId
        ? message.params.sessionId
        : `fake-fork-${process.pid}`;
      captureMcpServers(message);
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          sessionId: activeSessionId,
          ...configState(),
        },
      });
      return;
    case "session/set_model": {
      if (hangModelSwitch) {
        return;
      }
      const modelId = message.params?.modelId;
      const availableModels = cursorParameterizedModels
        ? cursorModelOptions()
        : fakeModels;
      if (
        (!cursorParameterizedModels && !modelConfig && !modelsField) ||
        typeof modelId !== "string" ||
        !availableModels.some((model) => model.value === modelId)
      ) {
        send({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32602, message: `model not found: ${modelId}` },
        });
        return;
      }
      if (!ignoreModelSet) {
        selectedModel = modelId;
      }
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: emptyModelResult ? {} : configState(),
      });
      return;
    }
    case "session/set_config_option": {
      const configId = message.params?.configId;
      const value = message.params?.value;
      if (configId === "model") {
        if (hangModelSwitch) {
          return;
        }
        if (setConfigModelError) {
          send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32603, message: "model config probe failed" },
          });
          return;
        }
        const availableModels = cursorParameterizedModels
          ? cursorModelOptions()
          : fakeModels;
        if (
          (!cursorParameterizedModels && !modelConfig) ||
          typeof value !== "string" ||
          !availableModels.some((model) => model.value === value)
        ) {
          send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32602, message: `model not found: ${value}` },
          });
          return;
        }
        if (!ignoreModelSet) {
          selectedModel = value;
        }
        send({
          jsonrpc: "2.0",
          id: message.id,
          result: emptyModelResult ? {} : configState(),
        });
        return;
      }
      if (configId === "effort") {
        if (
          setConfigEffortError === "1" ||
          setConfigEffortError === selectedModel
        ) {
          send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32603, message: "effort config update failed" },
          });
          return;
        }
        const efforts = cursorParameterizedModels
          ? ["low", "medium", "high", "xhigh"]
          : effortsByModel.get(selectedModel);
        if (
          (!cursorParameterizedModels && !thoughtLevelConfig) ||
          typeof value !== "string" ||
          !efforts?.includes(value)
        ) {
          send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32602, message: `effort not found: ${value}` },
          });
          return;
        }
        selectedEffort = value;
        send({ jsonrpc: "2.0", id: message.id, result: configState() });
        return;
      }
      if (configId === "mode" && modeConfig) {
        if (!modeOptions.some((option) => option.value === value)) {
          send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32602, message: `mode not found: ${value}` },
          });
          return;
        }
        selectedMode = value;
        send({ jsonrpc: "2.0", id: message.id, result: configState() });
        return;
      }
      if (configId === "fast" && cursorParameterizedModels) {
        if (setConfigFastError) {
          send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32603, message: "fast config update failed" },
          });
          return;
        }
        if (value !== "false" && value !== "true") {
          send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32602, message: `fast mode not found: ${value}` },
          });
          return;
        }
        selectedFast = value;
        send({ jsonrpc: "2.0", id: message.id, result: configState() });
        return;
      }
      if (configId === "reasoning_effort" && acceptNativeReasoning) {
        if (typeof value !== "string") {
          send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32602, message: `effort not found: ${value}` },
          });
          return;
        }
        selectedEffort = value;
        send({ jsonrpc: "2.0", id: message.id, result: configState() });
        return;
      }
      send({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32602, message: `Unknown config ${configId}` },
      });
      return;
    }
    case "session/prompt":
      if (JSON.stringify(message.params?.prompt ?? []).includes("reject-with-error-data")) {
        send({ jsonrpc: "2.0", id: message.id, error: {
          code: -32602, message: "Invalid params", data: { message: "Invalid model value: auto-smart" },
        } });
        return;
      }
      await handlePrompt(message);
      return;
    case "session/close":
      send({ jsonrpc: "2.0", id: message.id, result: {} });
      return;
    case "session/cancel":
      // FAKE_ACP_IGNORE_CANCEL=1: a wedged agent that never settles a cancelled prompt.
      if (process.env.FAKE_ACP_IGNORE_CANCEL === "1") return;
      if (activePromptId !== null) {
        const id = activePromptId;
        activePromptId = null;
        send({ jsonrpc: "2.0", id, result: { stopReason: "cancelled" } });
      }
      return;
    default:
      if (message.id !== undefined) {
        send({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: `Unknown method ${message.method}` },
        });
      }
  }
}

const rl = createInterface({ input: process.stdin, terminal: false });
rl.on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.id !== undefined && message.method === undefined) {
    const pending = pendingClientRequests.get(message.id);
    if (pending) {
      pendingClientRequests.delete(message.id);
      if (message.error) {
        pending.reject(new Error(message.error.message ?? "client error"));
      } else {
        pending.resolve(message.result);
      }
    }
    return;
  }
  void handleMessage(message);
});
rl.on("close", () => {
  process.exit(0);
});
