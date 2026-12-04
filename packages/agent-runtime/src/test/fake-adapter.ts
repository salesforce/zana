import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  clientTurnRequestIdSchema,
  isUserQuestionPendingInteractionPayload,
  isUserQuestionPendingInteractionResolution,
  threadScope,
  threadEventItemSchema,
  turnScope,
  type AvailableModel,
  type PendingInteractionUserQuestionOption,
  type ProviderCapabilities,
  type ThreadEvent,
} from "@zana-ai/zcc-domain/thread-runtime";
import type { AdapterCommand, ProviderAdapter } from "../provider-adapter.js";
import {
  ProviderResponseEncodeError,
  decodeNormalizedProviderToolCallRequest,
  BuildInteractiveResponseArgs,
} from "@zana-ai/zcc-provider-bridge-protocol/bridge-kit";
import {
  THREAD_DELTA_NOTIFICATION_METHOD,
  threadDeltaSchema,
  type ThreadDelta,
} from "@zana-ai/zcc-provider-bridge-protocol";
import type {
  DecodedInteractiveRequest,
  DecodedToolCallRequest,
  ProviderCommandPlan,
  ProviderInboundRequest,
  ProviderInteractiveResponse,
  ProviderRuntimeEvent,
} from "@zana-ai/zcc-provider-bridge-protocol/bridge-kit";
import {
  flattenPromptInputGroups,
  noPreparedProviderCommandDispatch,
} from "../provider-adapter.js";
import { parseAvailableModelList } from "../shared/available-models.js";
import { classifySessionExecutionSettingsChange } from "../execution-options.js";
type FakeUserQuestionCapability = ProviderCapabilities["supportsNativeUserQuestion"];

export interface CreateFakeProviderExecutionContext {
  displayName?: string;
  id?: string;
  scriptPath?: string;
  supportsNativeUserQuestion?: FakeUserQuestionCapability;
}

interface FakeEventMessage {
  method: string;
  params: Record<string, unknown>;
}

const DEFAULT_ADAPTER_ID = "fake";
const DEFAULT_DISPLAY_NAME = "Fake Provider";
const FAKE_USER_QUESTION_REQUEST_METHOD = "interaction/user_question";

function resolveTsxLoaderSpecifier(): string {
  return import.meta.resolve("tsx");
}

export function buildNodeScriptArgs(scriptPath: string): string[] {
  if (scriptPath.endsWith(".ts")) {
    return [
      "--conditions=source",
      "--import",
      resolveTsxLoaderSpecifier(),
      scriptPath,
    ];
  }

  return [scriptPath];
}

function resolveFakeProviderScriptPath(): string {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const candidates = [
    fileURLToPath(new URL("./fake-provider-script.ts", import.meta.url)),
    join(here, "..", "..", "src", "test", "fake-provider-script.ts"),
  ];
  let dir = here;
  for (let i = 0; i < 10; i += 1) {
    candidates.push(join(dir, "packages/agent-runtime/src/test/fake-provider-script.ts"));
    dir = dirname(dir);
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(
    "Missing fake provider script. Expected packages/agent-runtime/src/test/fake-provider-script.ts.",
  );
}

export const fakeProviderScriptPath = (() => {
  try {
    return resolveFakeProviderScriptPath();
  } catch {
    return "";
  }
})();

function buildCommandPlan(command: AdapterCommand): ProviderCommandPlan {
  switch (command.type) {
    case "initialize":
      return { kind: "request", method: "initialize", params: {} };
    case "model/list":
      return { kind: "request", method: "model/list", params: {} };
    case "provider/health":
      return { kind: "noop", reason: "fake provider has no CLI health" };
    case "skills/configure":
      return {
        kind: "request",
        method: "skills/configure",
        params: { skillRoots: command.skillRoots },
      };
    case "thread/start":
      return {
        kind: "request",
        method: "thread/start",
        params: {
          cwd: command.cwd,
          dynamicTools: command.dynamicTools,
          input: command.input,
          options: command.options,
          threadId: command.threadId,
        },
      };
    case "thread/resume":
      return {
        kind: "request",
        method: "thread/resume",
        params: {
          cwd: command.cwd,
          dynamicTools: command.dynamicTools,
          options: command.options,
          providerThreadId: command.providerThreadId,
          threadId: command.threadId,
          ...(command.requireNativeLoad === true
            ? { requireNativeLoad: true }
            : {}),
        },
      };
    case "thread/fork":
      return {
        kind: "request",
        method: "thread/fork",
        params: {
          cwd: command.cwd,
          dynamicTools: command.dynamicTools,
          options: command.options,
          sourceProviderThreadId: command.sourceProviderThreadId,
          threadId: command.threadId,
        },
      };
    case "turn/start":
      return {
        kind: "request",
        method: "turn/start",
        params: {
          input: flattenPromptInputGroups(command.input, command.inputGroups),
          options: command.options,
          providerThreadId: command.providerThreadId,
          threadId: command.threadId,
          clientRequestId: command.clientRequestId,
        },
      };
    case "turn/steer":
      return {
        kind: "request",
        method: "turn/steer",
        params: {
          expectedTurnId: command.expectedTurnId,
          input: flattenPromptInputGroups(command.input, command.inputGroups),
          providerThreadId: command.providerThreadId,
          threadId: command.threadId,
          clientRequestId: command.clientRequestId,
        },
      };
    case "thread/stop":
      return {
        kind: "request",
        method: "thread/stop",
        params: {
          activeTurnId: command.activeTurnId,
          providerThreadId: command.providerThreadId,
          threadId: command.threadId,
        },
      };
    case "thread/discard":
      return {
        kind: "request",
        method: "thread/discard",
        params: {
          providerThreadId: command.providerThreadId,
          threadId: command.threadId,
        },
      };
    case "thread/goal/clear":
      return {
        kind: "request",
        method: "thread/goal/clear",
        params: {
          providerThreadId: command.providerThreadId,
          threadId: command.threadId,
        },
      };
    case "thread/backgroundTask/stop":
      return {
        kind: "request",
        method: "thread/backgroundTask/stop",
        params: {
          providerThreadId: command.providerThreadId,
          threadId: command.threadId,
          providerItemId: command.itemId,
        },
      };
    case "thread/name/set":
      return {
        kind: "request",
        method: "thread/name/set",
        params: {
          providerThreadId: command.providerThreadId,
          threadId: command.threadId,
          title: command.title,
        },
      };
    case "thread/archive":
      return {
        kind: "request",
        method: "thread/archive",
        params: {
          providerThreadId: command.providerThreadId,
          threadId: command.threadId,
        },
      };
    case "thread/unarchive":
      return {
        kind: "request",
        method: "thread/unarchive",
        params: {
          providerThreadId: command.providerThreadId,
          threadId: command.threadId,
        },
      };
    case "thread/settings":
      // The fake provider does not advertise `threadSettings`.
      return { kind: "noop", reason: "threadSettings not advertised" };
    default: {
      const _exhaustive: never = command;
      throw new Error(`Unhandled fake adapter command: ${String(_exhaustive)}`);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stringParam(
  params: Record<string, unknown>,
  key: string,
): string | null {
  const value = params[key];
  return typeof value === "string" ? value : null;
}

function optionalStringParam(
  params: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = params[key];
  return typeof value === "string" ? value : undefined;
}

function booleanParam(params: Record<string, unknown>, key: string): boolean {
  const value = params[key];
  return typeof value === "boolean" ? value : false;
}

function turnIdParam(
  params: Record<string, unknown>,
): string | null | undefined {
  const value = params.turnId;
  if (value === null) {
    return null;
  }
  if (typeof value === "string") {
    return value;
  }
  return undefined;
}

function parseFakeQuestionOptions(
  value: unknown,
): PendingInteractionUserQuestionOption[] | null {
  if (!Array.isArray(value)) {
    return null;
  }

  const options: PendingInteractionUserQuestionOption[] = [];
  for (const optionValue of value) {
    if (!isRecord(optionValue)) {
      return null;
    }

    const optionValueId = stringParam(optionValue, "value");
    const label = stringParam(optionValue, "label");
    if (!optionValueId || !label) {
      return null;
    }

    const description = optionalStringParam(optionValue, "description");
    options.push(
      description
        ? { value: optionValueId, label, description }
        : { value: optionValueId, label },
    );
  }

  return options;
}

function toFakeEventMessage(
  event: ProviderRuntimeEvent,
): FakeEventMessage | null {
  if (typeof event.method !== "string" || !isRecord(event.params)) {
    return null;
  }
  return {
    method: event.method,
    params: event.params,
  };
}

function translateThreadDelta(event: ProviderRuntimeEvent): ThreadEvent[] {
  if (!isRecord(event.params)) return [];
  const threadId =
    typeof event.params.threadId === "string" ? event.params.threadId : "";
  if (!threadId || !Array.isArray(event.params.deltas)) return [];
  const events: ThreadEvent[] = [];
  let turnId = "";
  for (const raw of event.params.deltas) {
    const parsed = threadDeltaSchema.safeParse(raw);
    if (!parsed.success) continue;
    const delta = parsed.data;
    if ("providerTurnId" in delta && typeof delta.providerTurnId === "string") {
      turnId = delta.providerTurnId;
    }
    events.push(...translateFakeDelta(threadId, turnId, delta));
  }
  return events;
}

function translateFakeDelta(
  threadId: string,
  turnId: string,
  delta: ThreadDelta,
): ThreadEvent[] {
  switch (delta.kind) {
    case "turn.open":
      if (!turnId) return [];
      return [
        {
          type: "turn/started",
          threadId,
          providerThreadId: "",
          scope: turnScope(turnId),
          ...(delta.parentRef ? { parentToolCallId: delta.parentRef } : {}),
        },
      ];
    case "input.accepted": {
      const parsedId = clientTurnRequestIdSchema.safeParse(delta.clientRequestId);
      if (!parsedId.success || !turnId) return [];
      return [
        {
          type: "turn/input/accepted",
          threadId,
          providerThreadId: "",
          scope: turnScope(turnId),
          clientRequestId: parsedId.data,
        },
      ];
    }
    case "item.open": {
      if (delta.item.type !== "agentMessage" || !turnId) return [];
      const id = delta.key.providerItemId ?? "msg";
      return [
        {
          type: "item/started",
          threadId,
          providerThreadId: "",
          scope: turnScope(turnId),
          item: { type: "agentMessage", id, text: delta.item.text },
        },
      ];
    }
    case "item.close": {
      if (delta.item.type === 'planSteps' && turnId) {
        return [{ type: 'item/completed', threadId, providerThreadId: '', scope: turnScope(turnId),
          item: { type: 'planSteps', id: delta.key.providerItemId ?? 'plan', status: 'completed', steps: delta.item.steps } }];
      }
      if (delta.item.type !== "agentMessage" || !turnId) return [];
      const id = delta.key.providerItemId ?? "msg";
      return [
        {
          type: "item/completed",
          threadId,
          providerThreadId: "",
          scope: turnScope(turnId),
          item: { type: "agentMessage", id, text: delta.item.text },
        },
      ];
    }
    case "turn.boundary": {
      if (!turnId) return [];
      return [
        {
          type: "turn/completed",
          threadId,
          providerThreadId: "",
          scope: turnScope(turnId),
          status:
            delta.status === "failed" || delta.status === "interrupted"
              ? delta.status
              : "completed",
        },
      ];
    }
    default:
      return [];
  }
}

function translateEventMessage(event: ProviderRuntimeEvent): ThreadEvent[] {
  if (event.method === THREAD_DELTA_NOTIFICATION_METHOD) {
    return translateThreadDelta(event);
  }

  const message = toFakeEventMessage(event);
  if (!message) {
    return [];
  }

  const threadId =
    typeof message.params.threadId === "string" ? message.params.threadId : "";
  const turnId =
    typeof message.params.turnId === "string" ? message.params.turnId : "";
  const providerThreadId =
    typeof message.params.providerThreadId === "string"
      ? message.params.providerThreadId
      : "";

  switch (message.method) {
    case "thread/identity":
      return [
        {
          type: "thread/identity",
          threadId,
          providerThreadId,
          scope: threadScope(),
        },
      ];
    case "turn/started":
      return [
        {
          type: "turn/started",
          threadId,
          providerThreadId,
          scope: turnScope(turnId),
        },
      ];
    case "turn/input/accepted": {
      const parsedId = clientTurnRequestIdSchema.safeParse(
        message.params.clientRequestId,
      );
      if (!parsedId.success || !turnId) return [];
      return [
        {
          type: "turn/input/accepted",
          threadId,
          providerThreadId,
          scope: turnScope(turnId),
          clientRequestId: parsedId.data,
        },
      ];
    }
    case "turn/completed": {
      const status = message.params.status;
      return [
        {
          type: "turn/completed",
          threadId,
          providerThreadId,
          scope: turnScope(turnId),
          status:
            status === "failed" || status === "interrupted"
              ? status
              : "completed",
        },
      ];
    }
    case "item/started":
    case "item/completed": {
      const item = threadEventItemSchema.parse(message.params.item);
      if (item.type === "userMessage") {
        return [];
      }
      return [
        {
          type: message.method,
          threadId,
          providerThreadId,
          scope: turnScope(turnId),
          item,
        },
      ];
    }
    case "thread/name/updated":
      return [
        {
          type: "thread/name/updated",
          threadId,
          providerThreadId,
          scope: threadScope(),
          threadName:
            typeof message.params.threadName === "string"
              ? message.params.threadName
              : "",
        },
      ];
    // The runtime settles `thread/goal/clear` on this notification rather than
    // on the response, so a provider double that can drive that ordering needs
    // to translate it.
    case "thread/goal/cleared":
      return [
        {
          type: "thread/goal/cleared",
          threadId,
          providerThreadId,
          scope: threadScope(),
        },
      ];
    default:
      return [];
  }
}

function decodeToolCallRequest(
  request: ProviderInboundRequest,
): DecodedToolCallRequest | null {
  if (typeof request.id !== "string" && typeof request.id !== "number") {
    return null;
  }
  return decodeNormalizedProviderToolCallRequest(
    request.id,
    request.method,
    request.params,
  );
}

function decodeInteractiveRequest(
  request: ProviderInboundRequest,
): DecodedInteractiveRequest | null {
  if (
    request.method !== FAKE_USER_QUESTION_REQUEST_METHOD ||
    (typeof request.id !== "string" && typeof request.id !== "number") ||
    !isRecord(request.params)
  ) {
    return null;
  }

  const providerThreadId = stringParam(request.params, "providerThreadId");
  const turnId = turnIdParam(request.params);
  const prompt = stringParam(request.params, "prompt");
  const options = parseFakeQuestionOptions(request.params.options);
  if (!providerThreadId || turnId === undefined || !prompt || !options) {
    return null;
  }

  return {
    requestId: request.id,
    method: request.method,
    providerThreadId,
    turnId,
    threadId: optionalStringParam(request.params, "threadId"),
    payload: {
      kind: "user_question",
      questions: [
        {
          id: `${String(request.id)}:question-1`,
          prompt,
          shortLabel: optionalStringParam(request.params, "shortLabel"),
          multiSelect: booleanParam(request.params, "multiSelect"),
          options,
          allowFreeText: booleanParam(request.params, "allowFreeText"),
        },
      ],
    },
  };
}

function buildInteractiveResponse(
  args: BuildInteractiveResponseArgs,
): ProviderInteractiveResponse {
  if (
    !isUserQuestionPendingInteractionPayload(args.request.payload) ||
    !isUserQuestionPendingInteractionResolution(args.resolution)
  ) {
    throw new ProviderResponseEncodeError(
      "Fake provider interactive response kind does not match the request payload",
    );
  }

  return args.resolution;
}

function parseModelListResult(result: unknown): {
  models: AvailableModel[];
  selectedOnlyModels: AvailableModel[];
} {
  return parseAvailableModelList(result);
}

export function createFakeAdapter(
  options: CreateFakeProviderExecutionContext = {},
): ProviderAdapter {
  /*
   * Fake provider input control tokens:
   * - `delay:<ms>` delays turn completion by the requested duration.
   * - `call_tool:<name>` emits a provider-scoped tool call with required
   *   `providerThreadId` and no ZCC `threadId` hint.
   * - `call_tool_unresolved:<name>` emits the same tool call with a null
   *   `turnId`, matching the canonical bridge wire form for providers that
   *   cannot resolve the ZCC turn id.
   * - `ask_user` emits a provider-scoped user-question interactive request
   *   when the adapter is configured with `supportsNativeUserQuestion: true`.
   * - remaining text is echoed back as `Response to: ...`.
   */
  const supportsNativeUserQuestion = options.supportsNativeUserQuestion ?? false;

  return {
    approvalEnforcedBy: "runtime",
    buildCommandPlan,
    capabilities: {
      supportsThreadArchive: true,
      supportsThreadRename: true,
      supportsServiceTier: false,
      supportsNativeUserQuestion,
      supportsFork: true,
      supportsSessionRewind: true,
      permissionModes: ["accept-edits", "auto", "full"],
      modelCatalogScope: "host",
    },
    classifyExecutionSettingsChange: classifySessionExecutionSettingsChange,
    decodeToolCallRequest,
    decodeInteractiveRequest: supportsNativeUserQuestion
      ? decodeInteractiveRequest
      : undefined,
    displayName: options.displayName ?? DEFAULT_DISPLAY_NAME,
    id: options.id ?? DEFAULT_ADAPTER_ID,
    parseModelListResult,
    prepareTurnStart: noPreparedProviderCommandDispatch,
    process: {
      args: buildNodeScriptArgs(options.scriptPath ?? fakeProviderScriptPath),
      command: "node",
    },
    translateEvent(event) {
      return translateEventMessage(event);
    },
    translateAcceptedCommand({ command }) {
      if (command.type !== "turn/steer" && command.type !== "turn/start") {
        return [];
      }
      const parsedId = clientTurnRequestIdSchema.safeParse(command.clientRequestId);
      if (!parsedId.success) return [];
      const turnId = command.type === "turn/steer" ? command.expectedTurnId : undefined;
      if (!turnId) return [];
      return [
        {
          type: "turn/input/accepted",
          threadId: command.threadId,
          providerThreadId: command.providerThreadId,
          scope: turnScope(turnId),
          clientRequestId: parsedId.data,
        },
      ];
    },
    buildInteractiveResponse: supportsNativeUserQuestion
      ? buildInteractiveResponse
      : undefined,
  };
}
