import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

type JsonRecord = Record<string, unknown>;
type JsonRpcId = number | string;

interface ActiveTurn {
  timer: NodeJS.Timeout | null;
  turnId: string;
  /** Set while a `stream_refresh` run ticks; a `stream_refresh:finish` steer calls it. */
  finishRefreshStream?: () => void;
}

interface PendingToolCall {
  reportResult?: boolean;
  delayMs: number;
  responseText: string;
  threadId: string;
}

interface PendingUserQuestion {
  delayMs: number;
  threadId: string;
}

type ToolTurnIdMode = "active" | "unresolved";

interface ThreadState {
  activeTurn: ActiveTurn | null;
  providerThreadId: string;
  turnIdPrefix: string;
  turnCount: number;
  userMessageCount: number;
}

interface TurnPlan {
  delayMs: number;
  questionRequested: boolean;
  responseText: string;
  toolName: string | null;
  /** `tool_args:<base64url JSON object>`; `{}` when absent or malformed. */
  toolArguments: JsonRecord;
  toolTurnIdMode: ToolTurnIdMode;
}

const rl = createInterface({ input: process.stdin });

const threads = new Map<string, ThreadState>();
const pendingToolCalls = new Map<JsonRpcId, PendingToolCall>();
const pendingUserQuestions = new Map<JsonRpcId, PendingUserQuestion>();

let nextProviderThreadId = 1;
let nextToolCallId = 1;
let nextUserQuestionId = 10_000;
const USER_QUESTION_METHOD = "interaction/user_question";
const defaultModelList = {
  models: [
    {
      id: "fake-model",
      model: "fake-model",
      displayName: "Fake Model",
      description: "Fake model for integration and runtime tests",
      supportedReasoningEfforts: [
        {
          reasoningEffort: "low",
          description: "Low",
        },
        {
          reasoningEffort: "medium",
          description: "Medium",
        },
        {
          reasoningEffort: "high",
          description: "High",
        },
      ],
      defaultReasoningEffort: "medium",
      isDefault: true,
    },
  ],
  selectedOnlyModels: [],
};

// Test-only mode used by runtime command-contract coverage.
const simulateArchivedSession = process.argv.includes("--archived-session");
const simulateRateLimitedOnce = process.argv.includes("--rate-limited-once");
let remainingRateLimitedRejections = simulateRateLimitedOnce ? 1 : 0;
const failUnarchive = process.argv.includes("--unarchive-fails");
let failNextDiscard = process.argv.includes("--discard-fails-once");
const returnThreadIdAsProviderIdentity = process.argv.includes(
  "--thread-id-provider-identity",
);
// Exit right after reporting the archived error, so recovery has to work
// against a replacement process.
const exitAfterArchivedError = process.argv.includes("--exit-after-archived");
const archivedSessionMethods = new Set([
  "thread/fork",
  "thread/resume",
  "turn/start",
  "turn/steer",
]);
const unarchivedProviderThreadIds = new Set<string>();

function isJsonRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null;
}

function getJsonRpcId(value: unknown): JsonRpcId | undefined {
  return typeof value === "string" || typeof value === "number"
    ? value
    : undefined;
}

function getString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function getParams(message: JsonRecord): JsonRecord {
  return isJsonRecord(message.params) ? message.params : {};
}

// A fork reads its source session, so the source id is the one that can be
// archived. Every other method acts on the thread's own provider session.
function archivedSessionKey(params: JsonRecord): string {
  return getString(
    params.sourceProviderThreadId,
    getString(params.providerThreadId, getString(params.threadId, "unknown")),
  );
}

function rejectArchivedSession(message: JsonRecord): boolean {
  const method = getString(message.method);
  if (!simulateArchivedSession || !archivedSessionMethods.has(method)) {
    return false;
  }

  const providerThreadId = archivedSessionKey(getParams(message));
  if (unarchivedProviderThreadIds.has(providerThreadId)) {
    return false;
  }

  send({
    jsonrpc: "2.0",
    id: getJsonRpcId(message.id) ?? 0,
    error: {
      code: -32000,
      message: `session ${providerThreadId} is archived. Run codex unarchive ${providerThreadId} to unarchive it first.`,
      data: {
        recovery: {
          kind: "sessionArchived",
          message: `session ${providerThreadId} is archived. Run codex unarchive ${providerThreadId} to unarchive it first.`,
          retryable: true,
        },
      },
    },
  });
  if (exitAfterArchivedError) {
    process.exit(0);
  }
  return true;
}

function send(message: JsonRecord): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function sendDeltas(threadId: string, deltas: JsonRecord[]): void {
  send({
    jsonrpc: "2.0",
    method: "thread/delta",
    params: { threadId, deltas },
  });
}

function getThreadState(threadId: string): ThreadState | null {
  const thread = threads.get(threadId);
  if (!thread) {
    return null;
  }
  return thread;
}

function parseInputText(input: unknown): string {
  if (!Array.isArray(input)) {
    return "";
  }

  return input
    .filter((item) => isJsonRecord(item))
    .filter((item) => item.type === "text" && typeof item.text === "string")
    .map((item) => item.text)
    .join(" ");
}

function parseUserContent(input: unknown): JsonRecord[] {
  if (!Array.isArray(input)) {
    return [];
  }

  const content: JsonRecord[] = [];
  for (const item of input) {
    if (!isJsonRecord(item)) {
      continue;
    }
    if (item.type === "text" && typeof item.text === "string" && item.visibility !== "agent-only") {
      content.push({ type: "text", text: item.text });
    }
    if (item.type === "image" && typeof item.url === "string") {
      content.push({ type: "image", url: item.url });
    }
    if (item.type === "localImage" && typeof item.path === "string") {
      content.push({ type: "localImage", path: item.path });
    }
    if (item.type === "localFile" && typeof item.path === "string") {
      content.push({ type: "localFile", path: item.path });
    }
  }
  return content;
}

function parseTurnPlan(inputText: string): TurnPlan {
  const delayMatch = /(?:^|\s)delay:(\d+)(?:\s|$)/.exec(inputText);
  const userQuestionMatch = /(?:^|\s)ask_user(?:\s|$)/.exec(inputText);
  const unresolvedToolMatch =
    /(?:^|\s)call_tool_unresolved:([^\s]+)(?:\s|$)/.exec(inputText);
  const toolMatch =
    unresolvedToolMatch ?? /(?:^|\s)call_tool:([^\s]+)(?:\s|$)/.exec(inputText);

  let delayMs = delayMatch ? Number(delayMatch[1]) : 0;
  let toolName = toolMatch ? toolMatch[1] : null;
  const toolTurnIdMode = unresolvedToolMatch ? "unresolved" : "active";

  if (toolName && /^delay:\d+$/u.test(toolName)) {
    delayMs = Number(toolName.slice("delay:".length));
    toolName = null;
  }

  return {
    delayMs,
    questionRequested: Boolean(userQuestionMatch),
    responseText: inputText ? `Response to: ${inputText}` : "Response complete",
    toolName,
    toolArguments: parseToolArguments(inputText),
    toolTurnIdMode,
  };
}

function parseToolArguments(inputText: string): JsonRecord {
  const match = /(?:^|\s)tool_args:([A-Za-z0-9_-]+)(?:\s|$)/.exec(inputText);
  if (!match) return {};
  try {
    const parsed: unknown = JSON.parse(Buffer.from(match[1], "base64url").toString("utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as JsonRecord)
      : {};
  } catch {
    return {};
  }
}

function clearActiveTurn(thread: ThreadState): void {
  if (!thread.activeTurn) {
    return;
  }
  if (thread.activeTurn.timer) {
    clearTimeout(thread.activeTurn.timer);
  }
  thread.activeTurn = null;
}

function emitUserMessage(
  threadId: string,
  _turnId: string,
  input: unknown,
): void {
  const thread = getThreadState(threadId);
  if (!thread) {
    return;
  }
  const content = parseUserContent(input);
  if (content.length === 0) {
    return;
  }
  thread.userMessageCount += 1;
}

function completeTurn(
  threadId: string,
  status: string,
  responseText: string,
): void {
  const thread = getThreadState(threadId);
  if (!thread || !thread.activeTurn) {
    return;
  }

  const turn = thread.activeTurn;
  clearActiveTurn(thread);

  if (status === "completed") {
    const itemId = `msg-${thread.turnCount}`;
    sendDeltas(threadId, [
      {
        kind: "item.open",
        key: { providerItemId: itemId },
        item: { type: "agentMessage", text: "" },
        providerTurnId: turn.turnId,
      },
      {
        kind: "item.close",
        key: { providerItemId: itemId },
        status: "completed",
        item: { type: "agentMessage", text: responseText },
        providerTurnId: turn.turnId,
      },
      {
        kind: "turn.boundary",
        status: "completed",
        providerTurnId: turn.turnId,
      },
    ]);
    return;
  }

  sendDeltas(threadId, [
    {
      kind: "turn.boundary",
      status: status === "interrupted" ? "interrupted" : "failed",
      providerTurnId: turn.turnId,
    },
  ]);
}

function scheduleTurnCompletion(
  threadId: string,
  responseText: string,
  delayMs: number,
): void {
  const thread = getThreadState(threadId);
  if (!thread || !thread.activeTurn) {
    return;
  }

  thread.activeTurn.timer = setTimeout(() => {
    completeTurn(threadId, "completed", responseText);
  }, delayMs);
}

/**
 * Ticks stay inside the renderer's 100 ms trailing debounce, so a refresh that
 * only fires once events stop shows no progress. Each tick adds a timeline item.
 */
const REFRESH_TICK_MS = 50;

/** Completed nested work forces immediate host delivery during the refresh regression. */
function scheduleRefreshStream(threadId: string, durationMs: number): void {
  const thread = getThreadState(threadId)!;
  const turn = thread.activeTurn!;
  const ticks = Math.max(1, Math.min(1200, Math.ceil(durationMs / REFRESH_TICK_MS)));
  let tick = 0;
  let finishing = false;
  const progress = () => {
    const childTurnId = `${turn.turnId}-refresh-${++tick}`;
    sendDeltas(threadId, [
      { kind: 'turn.open', providerTurnId: childTurnId, parentRef: 'refresh-work' },
      { kind: 'turn.boundary', providerTurnId: childTurnId, status: 'completed' },
      {
        kind: 'item.close', key: { providerItemId: `refresh-${tick}` },
        item: { type: 'agentMessage', text: `Refresh progress ${tick}` },
        status: 'completed', providerTurnId: turn.turnId,
      },
    ]);
    if (tick === ticks || finishing) {
      completeTurn(threadId, 'completed', 'Refresh stream complete');
    } else {
      turn.timer = setTimeout(progress, REFRESH_TICK_MS);
    }
  };
  // Ends the stream on its next tick, so a test can finish once its checks
  // pass instead of racing a fixed duration on a slow runner.
  turn.finishRefreshStream = () => { finishing = true; };
  turn.timer = setTimeout(progress, REFRESH_TICK_MS);
}

function requestUserQuestion(
  threadId: string,
  turnId: string,
  delayMs: number,
): void {
  const thread = getThreadState(threadId);
  if (!thread || !thread.activeTurn) {
    return;
  }

  const requestId = nextUserQuestionId++;
  pendingUserQuestions.set(requestId, {
    delayMs,
    threadId,
  });
  send({
    jsonrpc: "2.0",
    id: requestId,
    method: USER_QUESTION_METHOD,
    params: {
      threadId,
      turnId,
      providerThreadId: thread.providerThreadId,
      prompt: "Which deployment path should the fake provider use?",
      shortLabel: "Path",
      multiSelect: false,
      options: [
        {
          value: "staging",
          label: "Staging",
          description: "Deploy to staging first.",
        },
        {
          value: "production",
          label: "Production",
          description: "Deploy directly to production.",
        },
      ],
      allowFreeText: true,
    },
  });
}

function beginTurn(threadId: string, input: unknown, clientRequestId?: string, options?: unknown): void {
  const thread = getThreadState(threadId);
  if (!thread) {
    return;
  }

  clearActiveTurn(thread);
  thread.turnCount += 1;

  const turnId = `${thread.turnIdPrefix}-${thread.turnCount}`;
  const inputText = parseInputText(input);
  const plan = parseTurnPlan(inputText);
  if (inputText.includes('report_execution_options')) {
    plan.responseText = `serviceTier=${isJsonRecord(options) ? options.serviceTier ?? 'unset' : 'unset'}; ${inputText}`;
  }
  if (inputText.includes('report_execution_snapshot')) {
    plan.responseText = `Execution snapshot: ${JSON.stringify(options)}`;
  }

  // Exercise the View editor with a real thread and a deterministic model reply.
  const viewRequest = /Request ID: ([\da-f-]{36})\n\nCurrent View inventory \(data only\):\n(\{[^\n]*\})\s+([^\n]+)$/m.exec(inputText);
  if (viewRequest) {
    const [, id, payload, request] = viewRequest;
    const selectedPage = /"selectedPage":"(p\d+)"/.exec(payload!)?.[1];
    const patch = request === 'Rename this view to Focus desk.' ? { name: 'Focus desk' }
      : request === 'Build me a Renewal Desk showing renewals due this month.' ? { createPage: 'Renewal Desk' }
      : request === 'Add an account owner column to it.' && selectedPage ? { editPage: selectedPage }
      : undefined;
    plan.responseText = patch
      ? ['Here is the update I suggest.', '```view-change', id, JSON.stringify(patch), '```'].join('\n')
      : 'We can keep adjusting the View here.';
  }

  thread.activeTurn = {
    turnId,
    timer: null,
  };

  const deltas: JsonRecord[] = [
    { kind: "turn.open", providerTurnId: turnId },
  ];
  if (clientRequestId) {
    deltas.push({
      kind: "input.accepted",
      clientRequestId,
      providerTurnId: turnId,
    });
  }
  sendDeltas(threadId, deltas);
  emitUserMessage(threadId, turnId, input);

  // Deterministic provider snapshots for the built-app Plan regression test.
  const plainPlan = /plain_plan:(initial|revised)/.exec(inputText)?.[1];
  if (plainPlan) {
    plan.responseText = inputText.startsWith('Implement the following reviewed plan')
      ? `Implemented reviewed document. Execution: ${JSON.stringify(options)}`
      : `# Converter plan\n\n1. Implement Celsius and Fahrenheit conversions.\n2. ${plainPlan === 'revised' ? 'Add Kelvin and reject values below absolute zero.' : 'Test round trips.'}\n3. Run node:test.\n\nFixture: plain_plan:${plainPlan}`;
  }

  const planSnapshot = /(?:^|\s)plan_snapshot:(initial|revised|done|empty)(?:\s|$)/.exec(inputText)?.[1];
  if (planSnapshot) {
    const steps = planSnapshot === 'initial'
      ? [{ step: 'Inspect implementation', status: 'active' }, { step: 'Obsolete step', status: 'pending' }]
      : planSnapshot === 'revised' ? [{ step: 'Inspect implementation', status: 'completed' }, { step: 'Verify behavior', status: 'active' }]
      : planSnapshot === 'done' ? [{ step: 'Inspect implementation', status: 'completed' }, { step: 'Verify behavior', status: 'completed' }] : [];
    sendDeltas(threadId, [{
      kind: 'item.close', key: { providerItemId: `plan-${turnId}` },
      item: { type: 'planSteps', steps }, status: 'completed', providerTurnId: turnId,
    }]);
  }

  if (/(?:^|\s)nested_turn(?:\s|$)/.test(inputText)) {
    const childTurnId = `${turnId}-child`;
    sendDeltas(threadId, [{ kind: "turn.open", providerTurnId: childTurnId, parentRef: "delegation-1" }]);
    // More output than the former server ancestry window, before a terminal
    // child event that omits the parent reference (as Codex does).
    for (let i = 0; i < 160; i++) {
      sendDeltas(threadId, [{
        kind: "item.close", key: { providerItemId: `progress-${i}` },
        item: { type: "agentMessage", text: `Progress ${i}` },
        status: "completed", providerTurnId: turnId,
      }]);
    }
    sendDeltas(threadId, [
      { kind: "turn.boundary", providerTurnId: childTurnId, status: "completed" },
      {
        kind: "item.close", key: { providerItemId: "after-child" },
        item: { type: "agentMessage", text: "Child finished; parent still running." },
        status: "completed", providerTurnId: turnId,
      },
    ]);
  }

  if (plan.questionRequested) {
    requestUserQuestion(threadId, turnId, plan.delayMs);
    return;
  }

  if (plan.toolName) {
    const toolCallId = nextToolCallId++;
    const params: JsonRecord = {
      providerThreadId: thread.providerThreadId,
      callId: `call-${toolCallId}`,
      tool: plan.toolName,
      arguments: plan.toolArguments,
    };
    params.turnId = plan.toolTurnIdMode === "active" ? turnId : null;
    pendingToolCalls.set(toolCallId, {
      reportResult: /(?:^|\s)report_tool_result(?:\s|$)/.test(inputText),
      delayMs: plan.delayMs,
      responseText: `Tool called: ${plan.toolName}`,
      threadId,
    });
    send({
      jsonrpc: "2.0",
      id: toolCallId,
      method: "item/tool/call",
      params,
    });
    return;
  }

  const refreshStream = /(?:^|\s)stream_refresh:(\d+)(?:\s|$)/.exec(inputText);
  if (refreshStream) {
    scheduleRefreshStream(threadId, Number(refreshStream[1]));
    return;
  }

  scheduleTurnCompletion(threadId, plan.responseText, plan.delayMs);
}

function startTurn(message: JsonRecord): void {
  const params = getParams(message);
  const threadId = getString(params.threadId, "unknown");
  const thread = getThreadState(threadId);
  if (!thread) {
    send({
      jsonrpc: "2.0",
      id: getJsonRpcId(message.id) ?? 0,
      error: { code: -32000, message: `Unknown thread: ${threadId}` },
    });
    return;
  }

  send({
    jsonrpc: "2.0",
    id: getJsonRpcId(message.id) ?? 0,
    result: { ok: true },
  });
  beginTurn(threadId, params.input, getString(params.clientRequestId) || undefined, params.options);
}

function startOrResumeThread(
  message: JsonRecord,
  mode: "fork" | "resume" | "start",
): void {
  const params = getParams(message);
  const threadId = getString(params.threadId, "unknown");
  const providerThreadId = returnThreadIdAsProviderIdentity
    ? threadId
    : mode === "resume"
      ? getString(params.providerThreadId) ||
        `resumed-${nextProviderThreadId++}`
      : `prov-${nextProviderThreadId++}`;

  threads.set(threadId, {
    activeTurn: null,
    providerThreadId,
    // Resume can run in a fresh process. Reusing turn-1 would collide with the
    // persisted completed turn and make the host discard the new boundaries.
    turnIdPrefix: mode === "resume" ? `turn-${randomUUID()}` : "turn",
    turnCount: 0,
    userMessageCount: 0,
  });

  send({
    jsonrpc: "2.0",
    id: getJsonRpcId(message.id) ?? 0,
    result: returnThreadIdAsProviderIdentity
      ? { threadId }
      : {
          providerThreadId,
          // Emulates a bridge that natively reloads the session.
          ...(mode === "resume" && params.requireNativeLoad === true
            ? { nativeLoaded: true }
            : {}),
        },
  });

  if (mode === "start" || mode === "fork") {
    send({
      jsonrpc: "2.0",
      method: "thread/identity",
      params: { threadId, providerThreadId },
    });
    if (Array.isArray(params.input) && params.input.length > 0) {
      beginTurn(threadId, params.input, undefined, params.options);
    }
  }
}

function handleToolResult(message: JsonRecord): boolean {
  const messageId = getJsonRpcId(message.id);
  if (messageId === undefined || typeof message.method === "string") {
    return false;
  }

  const pendingToolCall = pendingToolCalls.get(messageId);
  if (!pendingToolCall) {
    return false;
  }

  pendingToolCalls.delete(messageId);
  scheduleTurnCompletion(
    pendingToolCall.threadId,
    pendingToolCall.reportResult
      ? `${pendingToolCall.responseText}\n${JSON.stringify(message.result ?? message.error ?? null)}`
      : pendingToolCall.responseText,
    pendingToolCall.delayMs,
  );
  return true;
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string");
}

function describeUserQuestionAnswer(result: unknown): string {
  if (!isJsonRecord(result) || !isJsonRecord(result.answers)) {
    return "no answer";
  }

  const firstAnswer = Object.values(result.answers).find(isJsonRecord);
  if (!firstAnswer) {
    return "no answer";
  }

  const selected = stringArray(firstAnswer.selected);
  const freeText = getString(firstAnswer.freeText);
  return [...selected, freeText].filter((part) => part.length > 0).join(", ");
}

function handleUserQuestionResult(message: JsonRecord): boolean {
  const messageId = getJsonRpcId(message.id);
  if (messageId === undefined || typeof message.method === "string") {
    return false;
  }

  const pendingUserQuestion = pendingUserQuestions.get(messageId);
  if (!pendingUserQuestion) {
    return false;
  }

  pendingUserQuestions.delete(messageId);
  scheduleTurnCompletion(
    pendingUserQuestion.threadId,
    `Question answered: ${describeUserQuestionAnswer(message.result)}`,
    pendingUserQuestion.delayMs,
  );
  return true;
}

function handleMessage(message: JsonRecord): void {
  if (handleToolResult(message)) {
    return;
  }
  if (handleUserQuestionResult(message)) {
    return;
  }

  const method = getString(message.method);
  if (!method) {
    return;
  }

  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: getJsonRpcId(message.id) ?? 0,
      result: {
        protocolVersion: 2,
        capabilities: {
          grammarVersions: [3, 3],
          sessionRestore: true,
          fork: "tip",
          threadArchive: true,
          threadRename: true,
        },
      },
    });
    return;
  }

  if (method === "model/list") {
    send({
      jsonrpc: "2.0",
      id: getJsonRpcId(message.id) ?? 0,
      result: defaultModelList,
    });
    return;
  }

  if (method === "skills/configure") {
    send({
      jsonrpc: "2.0",
      id: getJsonRpcId(message.id) ?? 0,
      result: { ok: true },
    });
    return;
  }

  if (rejectArchivedSession(message)) {
    return;
  }

  if (method === "thread/start") {
    // E2E hook: while $HOME/.zcc/fake-fail-start-once exists, fail one thread/start and consume the file.
    // A file (not an env var) because the bridge process gets a sanitized environment.
    // Windows reports the home directory as USERPROFILE; the e2e fixture sets both.
    const homeDir = process.env.HOME ?? process.env.USERPROFILE;
    const failStartOnceFile = homeDir
      ? join(homeDir, ".zcc", "fake-fail-start-once")
      : undefined;
    if (failStartOnceFile && existsSync(failStartOnceFile)) {
      rmSync(failStartOnceFile, { force: true });
      send({
        jsonrpc: "2.0",
        id: getJsonRpcId(message.id) ?? 0,
        error: { code: -32000, message: "fake provider: scripted thread/start failure" },
      });
      return;
    }
    startOrResumeThread(message, "start");
    return;
  }

  if (method === "thread/resume") {
    startOrResumeThread(message, "resume");
    return;
  }

  if (method === "thread/fork") {
    startOrResumeThread(message, "fork");
    return;
  }

  if (method === "thread/unarchive") {
    if (failUnarchive) {
      send({
        jsonrpc: "2.0",
        id: getJsonRpcId(message.id) ?? 0,
        error: { code: -32000, message: "unarchive is unavailable" },
      });
      return;
    }
    unarchivedProviderThreadIds.add(archivedSessionKey(getParams(message)));
    send({
      jsonrpc: "2.0",
      id: getJsonRpcId(message.id) ?? 0,
      result: { ok: true },
    });
    return;
  }

  if (method === "turn/start") {
    if (remainingRateLimitedRejections > 0) {
      remainingRateLimitedRejections -= 1;
      send({
        jsonrpc: "2.0",
        id: getJsonRpcId(message.id) ?? 0,
        error: {
          code: -32000,
          message: "rate limited",
          data: {
            recovery: {
              kind: "rateLimited",
              message: "rate limited",
              retryable: true,
            },
          },
        },
      });
      return;
    }
    startTurn(message);
    return;
  }

  if (method === "turn/steer") {
    const params = getParams(message);
    const threadId = getString(params.threadId, "unknown");
    const thread = getThreadState(threadId);
    const clientRequestId = getString(params.clientRequestId);
    const turnId = thread?.activeTurn?.turnId || getString(params.expectedTurnId);
    if (clientRequestId && turnId) {
      sendDeltas(threadId, [{
        kind: "input.accepted",
        clientRequestId,
        providerTurnId: turnId
      }]);
    }
    if (thread?.activeTurn) {
      emitUserMessage(threadId, thread.activeTurn.turnId, params.input);
      if (/(?:^|\s)stream_refresh:finish(?:\s|$)/.test(parseInputText(params.input))) {
        thread.activeTurn.finishRefreshStream?.();
      }
    }
    send({
      jsonrpc: "2.0",
      id: getJsonRpcId(message.id) ?? 0,
      result: { ok: true },
    });
    return;
  }

  if (method === "thread/stop") {
    const params = getParams(message);
    const threadId = getString(params.threadId, "unknown");
    const thread = getThreadState(threadId);
    if (thread && thread.activeTurn) {
      completeTurn(threadId, "interrupted", "Interrupted");
    }
    send({
      jsonrpc: "2.0",
      id: getJsonRpcId(message.id) ?? 0,
      result: { ok: true },
    });
    return;
  }

  if (method === "thread/discard") {
    if (failNextDiscard) {
      failNextDiscard = false;
      send({
        jsonrpc: "2.0",
        id: getJsonRpcId(message.id) ?? 0,
        error: { code: -32000, message: "discard is temporarily unavailable" },
      });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: getJsonRpcId(message.id) ?? 0,
      result: { ok: true },
    });
    return;
  }

  if (method === "thread/goal/clear") {
    const params = getParams(message);
    const providerThreadId = getString(
      params.providerThreadId,
      getString(params.threadId, "unknown"),
    );
    send({
      jsonrpc: "2.0",
      method: "thread/goal/cleared",
      params: { threadId: providerThreadId },
    });
    send({
      jsonrpc: "2.0",
      id: getJsonRpcId(message.id) ?? 0,
      result: { cleared: true },
    });
    return;
  }

  if (method === "thread/name/set") {
    const params = getParams(message);
    const threadId = getString(params.threadId, "unknown");
    const thread = getThreadState(threadId);
    send({
      jsonrpc: "2.0",
      id: getJsonRpcId(message.id) ?? 0,
      result: { ok: true },
    });
    if (thread) {
      send({
        jsonrpc: "2.0",
        method: "thread/name/updated",
        params: {
          threadId,
          providerThreadId: thread.providerThreadId,
          threadName: getString(params.title),
        },
      });
    }
    return;
  }

  if (getJsonRpcId(message.id) !== undefined) {
    send({
      jsonrpc: "2.0",
      id: getJsonRpcId(message.id) ?? 0,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }
}

rl.on("line", (line) => {
  try {
    const parsed: unknown = JSON.parse(line);
    if (isJsonRecord(parsed)) {
      handleMessage(parsed);
    }
  } catch {
    return;
  }
});
