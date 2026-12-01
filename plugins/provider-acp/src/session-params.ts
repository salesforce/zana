/**
 * ACP session/model-list parameter mapping: an agent profile plus the
 * canonical execution options in, the bridge's session-construction and
 * model-list params out.
 */

import {
  type DynamicTool,
  type SessionMcpServer,
  type PermissionEscalation,
  type PermissionMode,
  type ReasoningLevel,
  type ServiceTier,
} from "@zana-ai/zcc-plugin-sdk/provider-bridge";
import path from "node:path";

import { ACP_DEFAULT_MODEL_ID } from "./bridge-protocol.js";
import { agentModelFamilyId } from "./bridge/model-catalog.js";
import type {
  AcpAgentNativeReasoning,
  AcpAgentPermissionCli,
  AcpAgentProfile,
  AcpAgentReasoningCli,
} from "./profiles.js";

/**
 * The execution-option subset the ACP session mapping reads. Structurally
 * satisfied by the canonical wire options (`bridgeExecutionOptionsSchema`
 * output).
 */
export interface AcpSessionExecutionOptions {
  model?: string | undefined;
  serviceTier?: ServiceTier | undefined;
  reasoningLevel?: ReasoningLevel | undefined;
  instructions?: string | undefined;
  envVars?: Record<string, string> | undefined;
  permissionMode: PermissionMode;
  permissionEscalation: PermissionEscalation | null;
  skillRoots?: readonly AcpSkillRoot[] | undefined;
  providerOptions?: Record<string, unknown> | undefined;
}

/**
 * A staged skill root in ACP's native form. ACP agents have no skill-directory
 * concept, so each root's skills are named inline in the session instructions;
 * the bridge maps the canonical `skills/configure` payload onto this.
 */
export interface AcpSkillRoot {
  id: string;
  skillDirectoryRootPath: string;
  skills: readonly { name: string; description: string }[];
}

export interface AcpAgentCommandParam {
  command: string;
  args: string[];
  cwd?: string;
  envVars?: Record<string, string>;
  /**
   * Deletes a throwaway discovery session from the agent's store; the literal
   * arg token `{sessionId}` is substituted. Set only on the discovery `agent`.
   */
  sessionCleanup?: { command: string; args: string[] };
  /**
   * Cheap CLI that prints one model id per line. A lazy (background) refresh
   * runs it instead of starting a discovery session. Set only on the
   * discovery `agent`.
   */
  discoveryListCommand?: { command: string; args: string[] };
}

/** What the bridge needs to discover an agent's models. */
export interface AcpModelListParams {
  /**
   * Command whose stdout lists one `id - Display Name` line per model. The
   * bridge groups the ids into model families with reasoning-effort variants
   * (see `bridge/model-catalog.ts`), falling back to the synthetic "Agent
   * default" entry when the command fails or lists nothing. Absent when the
   * profile has no list command — or when there is no profile at all, as in
   * the packaged-bridge smoke, which still gets a valid synthetic response.
   */
  listCommand?: AcpAgentCommandParam;
  /**
   * ACP-native model discovery command. Used only when `listCommand` is
   * absent: the bridge starts a throwaway session and reads the model select
   * from the `session/new` result's config state. Cursor's parameterized
   * picker also takes this path so family ids such as `grok-4.6` surface
   * instead of CLI variant ids.
   */
  agent?: AcpAgentCommandParam;
  /** Family ids served in the CLI catalog's default list. */
  primaryModels: string[];
  /**
   * Model ids to probe first within ACP-native reasoning discovery's fixed
   * deadline. Discovery still returns every advertised model in agent order.
   */
  reasoningProbePriorityModelIds: string[];
  /** Enables separate model, reasoning, and service-tier ACP options. */
  parameterizedModelPicker: boolean;
  reasoningCli?: AcpAgentReasoningCli;
  nativeReasoning?: AcpAgentNativeReasoning;
  /**
   * Background refresh: answered from the agent's `discoveryListCommand`
   * (basic models, no discovery session). An agent without that command
   * ignores `lazy` and returns a full result, so the host stops requesting it.
   */
  lazy?: boolean;
}

/**
 * Session-level model pin. CLI-style agents resolve (model, reasoningLevel,
 * serviceTier) to a raw model id and launch with `<selectFlag> <resolved-id>`.
 * ACP-native agents receive `{ modelId }` after `session/new` — via their
 * "model"-category config option (`session/set_config_option`) when they
 * advertise one, otherwise via `session/set_model`; if they expose a
 * `thought_level` config option, the bridge applies `reasoningLevel` via
 * `session/set_config_option`. Absent when the thread has no model preference.
 */
export type AcpModelSelection =
  | {
      listCommand: AcpAgentCommandParam;
      selectFlag: string;
      model: string;
      reasoningLevel?: ReasoningLevel;
      serviceTier?: ServiceTier;
    }
  | {
      modelId: string;
      reasoningLevel?: ReasoningLevel;
      serviceTier?: ServiceTier;
    };

/** Everything the bridge needs to construct one ACP agent session. */
export interface AcpSessionParams {
  dialectId?: string;
  threadId: string;
  cwd: string;
  agent: { command: string; args: string[] };
  modelSelection?: AcpModelSelection;
  acpMode?: string;
  /**
   * Launch-time reasoning level for agents that take reasoning as a global CLI
   * flag rather than an ACP `thought_level` config option.
   */
  launchReasoningLevel?: ReasoningLevel;
  reasoningCli?: AcpAgentReasoningCli;
  nativeReasoning?: AcpAgentNativeReasoning;
  /** Enables the agent's separate model configuration options. */
  parameterizedModelPicker: boolean;
  /**
   * Launch-time permission flags for agents whose own prompt policy must be
   * selected by CLI args rather than by ACP permission responses.
   */
  permissionCli?: AcpAgentPermissionCli;
  permissionMode: "accept-edits" | "full";
  permissionEscalation: PermissionEscalation | null;
  /** Roots (workspace plus configured extras) where client fs writes are allowed. */
  workspaceWriteRoots: string[];
  envVars?: Record<string, string>;
  /** Server-owned instructions; prepended to the session's first prompt. */
  instructions?: string;
  dynamicTools?: readonly DynamicTool[];
  /** Host-selected plugin MCP servers, delivered beside the zcc tool bridge. */
  mcpServers?: readonly SessionMcpServer[];
}

function sanitizeAcpSkillDescription(description: string): string {
  const sanitized = description
    .replace(/[\r\n]+/gu, " ")
    .replace(/\s+/gu, " ")
    .replace(/[<>]/gu, "")
    .trim();
  return sanitized.length > 0 ? sanitized : "(description unavailable)";
}

function buildAcpSkillsInstructions(
  skillRoots: readonly AcpSkillRoot[] | undefined,
): string | undefined {
  if (!skillRoots || skillRoots.length === 0) {
    return undefined;
  }

  const skillLines = skillRoots.flatMap((skillRoot) => {
    return skillRoot.skills.map((skill) => {
      const skillFilePath = path.join(
        skillRoot.skillDirectoryRootPath,
        skill.name,
        "SKILL.md",
      );
      return `- ${skill.name}: ${sanitizeAcpSkillDescription(skill.description)} (SKILL.md: ${skillFilePath})`;
    });
  });
  if (skillLines.length === 0) {
    return undefined;
  }

  return [
    "ZCC skills are reusable instruction folders. When the current task matches a listed skill description, read that skill's SKILL.md at the absolute path before proceeding; you may read supporting files in the same skill directory that SKILL.md references. If a listed path does not exist, the list is stale and should be ignored.",
    "",
    "Available ZCC skills:",
    ...skillLines,
  ].join("\n");
}

function buildAcpSessionInstructions(
  options: AcpSessionExecutionOptions,
): string | undefined {
  const baseInstructions = options.instructions?.trim();
  const skillsInstructions = buildAcpSkillsInstructions(options.skillRoots);
  const instructions = [baseInstructions, skillsInstructions].filter(
    (value): value is string => value !== undefined && value.length > 0,
  );
  return instructions.length > 0 ? instructions.join("\n\n") : undefined;
}

function buildAcpModelListCommand(
  profile: AcpAgentProfile,
): AcpAgentCommandParam | undefined {
  if (!profile.modelCli || profile.modelCli.listArgs.length === 0) {
    return undefined;
  }
  return {
    command: profile.agentCommand.command,
    args: [...profile.modelCli.listArgs],
    ...(profile.cwd !== undefined ? { cwd: profile.cwd } : {}),
    ...(profile.env !== undefined ? { envVars: profile.env } : {}),
  };
}

function buildAcpModelDiscoveryAgentCommand(
  profile: AcpAgentProfile,
): AcpAgentCommandParam | undefined {
  // A select flag means the list CLI is the whole discovery surface — effort
  // lives in the listed ids (`gpt-5-high`) and an ACP session would duplicate
  // that work. List-only CLIs still need a throwaway session so `thought_level`
  // can be probed per model. OpenCode itself is ACP-native (no list CLI).
  // Cursor's parameterized picker has no modelCli, so this path still runs.
  if (profile.modelCli?.selectFlag) {
    return undefined;
  }
  return {
    command: profile.agentCommand.command,
    args: [...profile.agentCommand.args],
    ...(profile.cwd !== undefined ? { cwd: profile.cwd } : {}),
    ...(profile.env !== undefined ? { envVars: profile.env } : {}),
    ...(profile.discoverySessionCleanup !== undefined
      ? {
          sessionCleanup: {
            command: profile.discoverySessionCleanup.command,
            args: [...profile.discoverySessionCleanup.args],
          },
        }
      : {}),
    ...(profile.discoveryListCommand !== undefined
      ? {
          discoveryListCommand: {
            command: profile.discoveryListCommand.command,
            args: [...profile.discoveryListCommand.args],
          },
        }
      : {}),
  };
}

interface AcpModelListOptions {
  lazy?: boolean;
  parameterizedModelPicker: boolean;
  primaryModels?: readonly string[];
  reasoningProbePriorityModelIds: readonly string[];
}

/**
 * Model-discovery params derived from the profile. A null profile means the
 * request carried no launch spec; the bridge then serves its synthetic
 * default entry rather than failing the picker.
 */
export function buildAcpModelListParams(
  profile: AcpAgentProfile | null,
  options: AcpModelListOptions,
): AcpModelListParams {
  const primaryModels = [
    ...(options.primaryModels ?? profile?.modelCli?.primaryModels ?? []),
  ];
  const reasoningProbePriorityModelIds = [
    ...options.reasoningProbePriorityModelIds,
  ];
  if (profile === null) {
    return {
      primaryModels,
      reasoningProbePriorityModelIds,
      parameterizedModelPicker: options.parameterizedModelPicker,
      ...(options.lazy === true ? { lazy: true } : {}),
    };
  }
  const listCommand = buildAcpModelListCommand(profile);
  const agent = buildAcpModelDiscoveryAgentCommand(profile);
  return {
    ...(listCommand !== undefined ? { listCommand } : {}),
    ...(agent !== undefined ? { agent } : {}),
    primaryModels,
    reasoningProbePriorityModelIds,
    parameterizedModelPicker: options.parameterizedModelPicker,
    ...(options.lazy === true ? { lazy: true } : {}),
    ...(profile.reasoningCli !== undefined
      ? { reasoningCli: profile.reasoningCli }
      : {}),
    ...(profile.nativeReasoning !== undefined
      ? { nativeReasoning: profile.nativeReasoning }
      : {}),
  };
}

interface CursorParameterizedSelection {
  modelId: string;
  reasoningLevel?: ReasoningLevel;
}

const CURSOR_LEGACY_FAMILY_SELECTIONS: Readonly<
  Record<string, CursorParameterizedSelection>
> = {
  "claude-4-sonnet": { modelId: "claude-sonnet-4" },
  "claude-4.5-opus": { modelId: "claude-opus-4-5" },
  "claude-4.5-sonnet": { modelId: "claude-sonnet-4-5" },
  "claude-4.6-opus": { modelId: "claude-opus-4-6" },
  "claude-4.6-sonnet": { modelId: "claude-sonnet-4-6" },
  "gemini-3.6-flash-minimal": {
    modelId: "gemini-3.6-flash",
    reasoningLevel: "low",
  },
  "gpt-5.1-codex-max": { modelId: "gpt-5.1" },
};

function cursorParameterizedSelection(
  model: string,
  reasoningLevel: ReasoningLevel | undefined,
): CursorParameterizedSelection {
  // Cursor's parameterized ACP picker advertises Auto as `default`.
  // `auto` is a legacy CLI alias; `auto-smart` is not an ACP model ID.
  const familyId =
    model === "auto" || model === "default"
      ? "default"
      : agentModelFamilyId(model);
  const bareFamilyId = familyId.startsWith("cursor-")
    ? familyId.slice("cursor-".length)
    : familyId;
  const selection = CURSOR_LEGACY_FAMILY_SELECTIONS[bareFamilyId] ?? {
    modelId: bareFamilyId,
  };
  return selection.reasoningLevel !== undefined || reasoningLevel === undefined
    ? selection
    : { ...selection, reasoningLevel };
}

/**
 * The model pin a set of execution options asks for. The bridge calls this at
 * session construction and again on every follow-up turn, so both read the
 * selection through one mapping.
 *
 * Sentinels that mean "leave the agent's own default pinned" are never
 * forwarded.
 */
export function buildAcpModelSelectionParam(
  profile: AcpAgentProfile,
  options: AcpSessionExecutionOptions,
  parameterizedModelPicker: boolean,
  dialectId: string | undefined,
): { modelSelection?: AcpModelSelection } {
  const model = options.model;
  const listCommand = buildAcpModelListCommand(profile);
  // `"acp-default"` is the synthetic catalog row. `"default"` is Cursor's Auto
  // family when the parameterized picker is on, and the host placeholder when
  // it is off — forwarding the placeholder as `session/set_model` makes
  // OpenCode reject the session with `model not found: default`.
  if (!model || model === ACP_DEFAULT_MODEL_ID) {
    return {};
  }
  if (!parameterizedModelPicker && model === "default") {
    return {};
  }
  if (
    parameterizedModelPicker ||
    !listCommand ||
    !profile.modelCli?.selectFlag
  ) {
    const modelSelection =
      parameterizedModelPicker && dialectId === "cursor"
        ? cursorParameterizedSelection(model, options.reasoningLevel)
        : {
            modelId: model,
            ...(options.reasoningLevel !== undefined
              ? { reasoningLevel: options.reasoningLevel }
              : {}),
          };
    return {
      modelSelection: {
        ...modelSelection,
        ...(parameterizedModelPicker && options.serviceTier !== undefined
          ? { serviceTier: options.serviceTier }
          : {}),
      },
    };
  }
  return {
    modelSelection: {
      listCommand,
      selectFlag: profile.modelCli.selectFlag,
      model,
      ...(options.reasoningLevel !== undefined
        ? { reasoningLevel: options.reasoningLevel }
        : {}),
      ...(options.serviceTier === "fast"
        ? { serviceTier: options.serviceTier }
        : {}),
    },
  };
}

export interface BuildAcpSessionParamsArgs {
  additionalWorkspaceWriteRoots: readonly string[];
  cwd: string;
  /** The dialect the registering plugin named for this agent, if any. */
  dialectId?: string | undefined;
  dynamicTools?: readonly DynamicTool[] | undefined;
  mcpServers?: readonly SessionMcpServer[] | undefined;
  options: AcpSessionExecutionOptions;
  profile: AcpAgentProfile;
  /** Provider label used in user-facing capability errors. */
  providerLabel: string;
  threadId: string;
  parameterizedModelPicker: boolean;
}

/** The bridge's session-construction params for a thread start/resume/fork. */
export function buildAcpSessionParams(
  args: BuildAcpSessionParamsArgs,
): AcpSessionParams {
  const { options, profile } = args;
  const instructions = buildAcpSessionInstructions(options);
  const cwd = profile.cwd ?? args.cwd;
  const envVars = {
    ...(profile.env ?? {}),
    ...(options.envVars ?? {}),
  };
  if (options.permissionMode === "auto") {
    throw new Error(
      `Provider "${args.providerLabel}" does not support permission mode "auto".`,
    );
  }
  return {
    threadId: args.threadId,
    ...(args.dialectId !== undefined ? { dialectId: args.dialectId } : {}),
    cwd,
    agent: {
      command: profile.agentCommand.command,
      args: [...profile.agentCommand.args],
    },
    ...buildAcpModelSelectionParam(
      profile,
      options,
      args.parameterizedModelPicker,
      args.dialectId,
    ),
    ...(typeof options.providerOptions?.acpMode === "string"
      ? { acpMode: options.providerOptions.acpMode }
      : {}),
    parameterizedModelPicker: args.parameterizedModelPicker,
    ...(profile.reasoningCli !== undefined
      ? { reasoningCli: profile.reasoningCli }
      : {}),
    ...(profile.nativeReasoning !== undefined
      ? { nativeReasoning: profile.nativeReasoning }
      : {}),
    ...(profile.permissionCli !== undefined
      ? { permissionCli: profile.permissionCli }
      : {}),
    ...(profile.reasoningCli !== undefined &&
    options.reasoningLevel !== undefined
      ? { launchReasoningLevel: options.reasoningLevel }
      : {}),
    permissionMode: options.permissionMode,
    permissionEscalation: options.permissionEscalation,
    workspaceWriteRoots: [cwd, ...args.additionalWorkspaceWriteRoots],
    ...(Object.keys(envVars).length > 0 ? { envVars } : {}),
    ...(instructions ? { instructions } : {}),
    ...(args.dynamicTools && args.dynamicTools.length > 0
      ? { dynamicTools: args.dynamicTools }
      : {}),
    ...(args.mcpServers && args.mcpServers.length > 0
      ? { mcpServers: args.mcpServers.map((server) => ({ ...server })) }
      : {}),
  };
}
