/**
 * Types and schemas for the `claude` CLI stream-json control protocol, written
 * from observed wire traffic (`claude --input-format stream-json
 * --output-format stream-json`). Every line the CLI writes is validated at the
 * envelope level; payloads the bridge does not interpret pass through.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ClaudeSuggestedPermissionUpdate } from "../interactive-contract.js";
import type { ClaudePermissionMode } from "../interactive-contract.js";

// ---------------------------------------------------------------------------
// Session configuration (what the bridge asks the CLI for)
// ---------------------------------------------------------------------------

export type ClaudeEffort = "low" | "medium" | "high" | "xhigh" | "max";

export type ClaudeSystemPrompt =
  | string
  | { type: "preset"; preset: "claude_code"; append?: string };

export type ClaudeThinkingConfig =
  | { type: "adaptive"; display?: "summarized" | "omitted" }
  | { type: "disabled" };

export type ClaudeSettingSource = "user" | "project" | "local";

export interface ClaudeSandboxSettings {
  enabled?: boolean;
  failIfUnavailable?: boolean;
  autoAllowBashIfSandboxed?: boolean;
  allowUnsandboxedCommands?: boolean;
  network?: { allowLocalBinding?: boolean; [key: string]: unknown };
  filesystem?: { allowWrite?: string[]; [key: string]: unknown };
  [key: string]: unknown;
}

/** The subset of Claude Code settings the bridge writes or reads. */
export interface ClaudeSettings {
  autoMemoryEnabled?: boolean;
  enableWorkflows?: boolean;
  ultracode?: boolean;
  effortLevel?: ClaudeEffort;
  sandbox?: ClaudeSandboxSettings;
  permissions?: Record<string, unknown>;
  apiKeyHelper?: string;
  env?: Record<string, string>;
  [key: string]: unknown;
}

export interface ClaudeLocalPlugin {
  type: "local";
  path: string;
}

export type ClaudeExternalMcpServerConfig =
  | {
      type?: "stdio";
      command: string;
      args?: string[];
      env?: Record<string, string>;
    }
  | { type: "http" | "sse"; url: string; headers?: Record<string, string> };

/** An MCP server served by this process over the control channel. */
export interface ClaudeInProcessMcpServerConfig {
  type: "sdk";
  name: string;
  instance: McpServer;
}

export type ClaudeMcpServerConfig =
  | ClaudeExternalMcpServerConfig
  | ClaudeInProcessMcpServerConfig;

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

export const CLAUDE_HOOK_EVENTS = [
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
  "PermissionDenied",
  "SubagentStart",
  "SubagentStop",
  "Stop",
  "UserPromptSubmit",
  "SessionStart",
  "SessionEnd",
  "Notification",
  "PreCompact",
] as const;
export type ClaudeHookEvent = (typeof CLAUDE_HOOK_EVENTS)[number];

interface ClaudeHookInputBase {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  permission_mode?: string;
  agent_id?: string;
  agent_type?: string;
  prompt_id?: string;
  [key: string]: unknown;
}

export interface ClaudePreToolUseHookInput extends ClaudeHookInputBase {
  hook_event_name: "PreToolUse";
  tool_name: string;
  tool_input: unknown;
  tool_use_id: string;
}
export interface ClaudePostToolUseHookInput extends ClaudeHookInputBase {
  hook_event_name: "PostToolUse";
  tool_name: string;
  tool_input?: unknown;
  tool_response?: unknown;
  tool_use_id: string;
}
export interface ClaudePostToolUseFailureHookInput extends ClaudeHookInputBase {
  hook_event_name: "PostToolUseFailure";
  tool_name: string;
  tool_input?: unknown;
  tool_use_id: string;
  error?: unknown;
  is_interrupt?: boolean;
}
export interface ClaudePermissionRequestHookInput extends ClaudeHookInputBase {
  hook_event_name: "PermissionRequest";
  tool_name: string;
  tool_input?: unknown;
}
export interface ClaudePermissionDeniedHookInput extends ClaudeHookInputBase {
  hook_event_name: "PermissionDenied";
  tool_name: string;
  tool_use_id: string;
}
export interface ClaudeSubagentStartHookInput extends ClaudeHookInputBase {
  hook_event_name: "SubagentStart";
  agent_id: string;
}
export interface ClaudeSubagentStopHookInput extends ClaudeHookInputBase {
  hook_event_name: "SubagentStop";
  agent_id: string;
}
export interface ClaudeStopHookInput extends ClaudeHookInputBase {
  hook_event_name: "Stop";
  session_crons?: Array<{ id: string; [key: string]: unknown }>;
}
export interface ClaudeOtherHookInput extends ClaudeHookInputBase {
  hook_event_name:
    | "UserPromptSubmit"
    | "SessionStart"
    | "SessionEnd"
    | "Notification"
    | "PreCompact";
}

export type ClaudeHookInput =
  | ClaudePreToolUseHookInput
  | ClaudePostToolUseHookInput
  | ClaudePostToolUseFailureHookInput
  | ClaudePermissionRequestHookInput
  | ClaudePermissionDeniedHookInput
  | ClaudeSubagentStartHookInput
  | ClaudeSubagentStopHookInput
  | ClaudeStopHookInput
  | ClaudeOtherHookInput;

export interface ClaudeHookOutput {
  continue?: boolean;
  suppressOutput?: boolean;
  stopReason?: string;
  decision?: "approve" | "block";
  reason?: string;
  systemMessage?: string;
  hookSpecificOutput?:
    | {
        hookEventName: "PreToolUse";
        permissionDecision?: "allow" | "deny" | "ask";
        permissionDecisionReason?: string;
        updatedInput?: Record<string, unknown>;
      }
    | { hookEventName: Exclude<ClaudeHookEvent, "PreToolUse">; [key: string]: unknown };
}

export type ClaudeHookCallback = (
  input: ClaudeHookInput,
  toolUseId: string | undefined,
  context: { signal: AbortSignal },
) => Promise<ClaudeHookOutput>;

export interface ClaudeHookMatcher {
  matcher?: string;
  hooks: ClaudeHookCallback[];
  timeout?: number;
}

export type ClaudeHooks = Partial<Record<ClaudeHookEvent, ClaudeHookMatcher[]>>;

// ---------------------------------------------------------------------------
// Tool permission callback
// ---------------------------------------------------------------------------

export type ClaudeDecisionClassification =
  | "user_temporary"
  | "user_permanent"
  | "user_reject";

export type ClaudePermissionResult =
  | {
      behavior: "allow";
      updatedInput?: Record<string, unknown>;
      updatedPermissions?: ClaudeSuggestedPermissionUpdate[];
      decisionClassification?: ClaudeDecisionClassification;
      toolUseID?: string;
    }
  | {
      behavior: "deny";
      message: string;
      interrupt?: boolean;
      decisionClassification?: ClaudeDecisionClassification;
      toolUseID?: string;
    };

export interface ClaudeCanUseToolOptions {
  signal: AbortSignal;
  suggestions?: unknown[];
  blockedPath?: string;
  decisionReason?: string;
  title?: string;
  displayName?: string;
  description?: string;
  toolUseID: string;
  agentID?: string;
  /** The control request id of this permission prompt. */
  requestId?: string;
}

export type ClaudeCanUseTool = (
  toolName: string,
  input: Record<string, unknown>,
  options: ClaudeCanUseToolOptions,
) => Promise<ClaudePermissionResult>;

// ---------------------------------------------------------------------------
// Messages the CLI streams on stdout
// ---------------------------------------------------------------------------

export type ClaudeAssistantError =
  | "authentication_failed"
  | "oauth_org_not_allowed"
  | "billing_error"
  | "rate_limit"
  | "invalid_request"
  | "model_not_found"
  | "server_error"
  | "unknown"
  | "max_output_tokens";

export type ClaudeContentBlock =
  | { type: "text"; text: string; [key: string]: unknown }
  | { type: "thinking"; thinking: string; [key: string]: unknown }
  | { type: "tool_use"; id: string; name: string; input: unknown; [key: string]: unknown }
  | { type: "tool_result"; tool_use_id: string; content?: unknown; is_error?: boolean; [key: string]: unknown }
  | { type: "image" | "redacted_thinking" | "server_tool_use" | "web_search_tool_result" | "tool_reference"; [key: string]: unknown };

interface ClaudeMessageBase {
  session_id: string;
  uuid?: string;
  [key: string]: unknown;
}

export interface ClaudeAssistantStreamMessage extends ClaudeMessageBase {
  type: "assistant";
  message: {
    id?: string;
    model?: string;
    role?: "assistant";
    content: ClaudeContentBlock[];
    usage?: Record<string, unknown>;
    [key: string]: unknown;
  };
  parent_tool_use_id: string | null;
  error?: ClaudeAssistantError;
}

export interface ClaudeUserStreamMessage extends ClaudeMessageBase {
  type: "user";
  message: { role: "user"; content: string | ClaudeContentBlock[]; [key: string]: unknown };
  parent_tool_use_id: string | null;
  isSynthetic?: boolean;
  tool_use_result?: unknown;
}

export interface ClaudeResultStreamMessage extends ClaudeMessageBase {
  type: "result";
  subtype: string;
  is_error?: boolean;
  duration_ms?: number;
  duration_api_ms?: number;
  num_turns?: number;
  result?: string;
  stop_reason?: string | null;
  total_cost_usd?: number;
  usage: {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
    [key: string]: unknown;
  };
  modelUsage?: Record<string, { contextWindow?: number; [key: string]: unknown }>;
  errors?: string[];
  permission_denials?: unknown[];
}

export interface ClaudeSystemStreamMessage extends ClaudeMessageBase {
  type: "system";
  subtype: string;
}

export interface ClaudeStreamEventStreamMessage extends ClaudeMessageBase {
  type: "stream_event";
  event: unknown;
  parent_tool_use_id: string | null;
}

export interface ClaudeOtherStreamMessage extends ClaudeMessageBase {
  type:
    | "rate_limit_event"
    | "conversation_reset"
    | "tool_progress"
    | "auth_status"
    | "tool_use_summary"
    | "prompt_suggestion";
}

export type ClaudeStreamMessage =
  | ClaudeAssistantStreamMessage
  | ClaudeUserStreamMessage
  | ClaudeResultStreamMessage
  | ClaudeSystemStreamMessage
  | ClaudeStreamEventStreamMessage
  | ClaudeOtherStreamMessage;

export type ClaudeResultUsage = ClaudeResultStreamMessage["usage"];

/** A user turn written to the CLI's stdin. */
export interface ClaudeUserInputMessage {
  type: "user";
  message: { role: "user"; content: string | ClaudeContentBlock[] };
  parent_tool_use_id: string | null;
  session_id: string;
  uuid?: string;
}

// ---------------------------------------------------------------------------
// Initialize response
// ---------------------------------------------------------------------------

export const claudeModelInfoSchema = z
  .object({
    value: z.string(),
    resolvedModel: z.string().optional(),
    displayName: z.string(),
    description: z.string(),
    supportsEffort: z.boolean().optional(),
    supportedEffortLevels: z
      .array(z.enum(["low", "medium", "high", "xhigh", "max"]))
      .optional()
      .catch(undefined),
    supportsAdaptiveThinking: z.boolean().optional(),
  })
  .passthrough();
export type ClaudeModelInfo = z.infer<typeof claudeModelInfoSchema>;

export const claudeAccountInfoSchema = z
  .object({
    email: z.string().optional(),
    organization: z.string().optional(),
    subscriptionType: z.string().optional(),
    tokenSource: z.string().optional(),
    apiKeySource: z.string().optional(),
    apiProvider: z.string().optional(),
  })
  .passthrough();
export type ClaudeAccountInfo = z.infer<typeof claudeAccountInfoSchema>;

export const claudeInitializeResponseSchema = z
  .object({
    commands: z.array(z.unknown()).optional().catch([]),
    agents: z.array(z.unknown()).optional().catch([]),
    models: z
      .array(claudeModelInfoSchema.nullable().catch(null))
      .optional()
      .catch([])
      .transform((rows) =>
        (rows ?? []).filter((row): row is ClaudeModelInfo => row !== null),
      ),
    account: claudeAccountInfoSchema.optional().catch({}).transform((value) => value ?? {}),
    pid: z.number().optional(),
    claude_code_version: z.string().optional(),
    current_permission_mode: z.string().optional(),
    session_state: z.string().optional(),
    capabilities: z.array(z.string()).optional().catch([]),
  })
  .passthrough();
export type ClaudeInitializeResponse = z.infer<typeof claudeInitializeResponseSchema>;

export const claudeUsageResponseSchema = z
  .object({
    rate_limits_available: z.boolean().optional(),
    rate_limits: z.unknown().optional(),
    subscription_type: z.string().nullish(),
  })
  .passthrough();
export type ClaudeUsageResponse = z.infer<typeof claudeUsageResponseSchema>;

export const claudeGetSettingsResponseSchema = z
  .object({
    effective: z
      .object({
        apiKeyHelper: z.string().optional().catch(undefined),
        env: z.record(z.string(), z.string()).optional().catch(undefined),
      })
      .passthrough()
      .optional()
      .catch({})
      .transform((value) => value ?? {}),
  })
  .passthrough();
export type ClaudeGetSettingsResponse = z.infer<typeof claudeGetSettingsResponseSchema>;

// ---------------------------------------------------------------------------
// Wire envelope schemas (stdout)
// ---------------------------------------------------------------------------

const controlRequestIdSchema = z.string().min(1).max(256);

export const canUseToolRequestSchema = z
  .object({
    subtype: z.literal("can_use_tool"),
    tool_name: z.string().min(1),
    input: z.record(z.string(), z.unknown()),
    permission_suggestions: z.array(z.unknown()).optional(),
    blocked_path: z.string().optional(),
    decision_reason: z.string().optional(),
    title: z.string().optional(),
    display_name: z.string().optional(),
    description: z.string().optional(),
    tool_use_id: z.string().min(1),
    agent_id: z.string().optional(),
  })
  .passthrough();

export const hookCallbackRequestSchema = z
  .object({
    subtype: z.literal("hook_callback"),
    callback_id: z.string().min(1),
    input: z.object({ hook_event_name: z.string().min(1) }).passthrough(),
    tool_use_id: z.string().optional(),
  })
  .passthrough();

export const jsonRpcMessageSchema = z
  .object({
    jsonrpc: z.literal("2.0").optional(),
    id: z.union([z.string(), z.number()]).optional(),
    method: z.string().optional(),
  })
  .passthrough();

export const mcpMessageRequestSchema = z
  .object({
    subtype: z.literal("mcp_message"),
    server_name: z.string().min(1),
    message: jsonRpcMessageSchema,
  })
  .passthrough();

export const inboundControlRequestSchema = z.object({
  type: z.literal("control_request"),
  request_id: controlRequestIdSchema,
  request: z.object({ subtype: z.string().min(1) }).passthrough(),
});

export const controlResponseSchema = z.object({
  type: z.literal("control_response"),
  response: z.discriminatedUnion("subtype", [
    z
      .object({
        subtype: z.literal("success"),
        request_id: controlRequestIdSchema,
        response: z.record(z.string(), z.unknown()).optional(),
      })
      .passthrough(),
    z
      .object({
        subtype: z.literal("error"),
        request_id: controlRequestIdSchema,
        error: z.string().optional(),
      })
      .passthrough(),
  ]),
});

export const controlCancelRequestSchema = z.object({
  type: z.literal("control_cancel_request"),
  request_id: controlRequestIdSchema,
});

export const keepAliveSchema = z.object({ type: z.literal("keep_alive") }).passthrough();

/** Any non-control line: a stream message for the bridge. */
export const streamMessageEnvelopeSchema = z
  .object({ type: z.string().min(1), session_id: z.string().optional() })
  .passthrough();

export type ClaudeInboundControlRequest = z.infer<typeof inboundControlRequestSchema>;

// ---------------------------------------------------------------------------
// Outbound control requests (client -> CLI)
// ---------------------------------------------------------------------------

export type ClaudeOutboundControlRequest =
  | {
      subtype: "initialize";
      hooks?: Partial<Record<ClaudeHookEvent, Array<{ matcher?: string; hookCallbackIds: string[]; timeout?: number }>>>;
      sdkMcpServers?: string[];
      systemPrompt?: string;
      appendSystemPrompt?: string;
      skills?: string[];
    }
  | { subtype: "set_model"; model?: string }
  | { subtype: "set_permission_mode"; mode: ClaudePermissionMode }
  | { subtype: "apply_flag_settings"; settings: ClaudeSettings }
  | { subtype: "stop_task"; task_id: string }
  | { subtype: "rename_session"; title: string; source: "host" }
  | { subtype: "interrupt" }
  | { subtype: "get_usage"; skip_behaviors?: boolean }
  | { subtype: "get_settings" };
