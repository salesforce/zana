import {
  availableModelSchema,
  clientTurnRequestIdSchema,
  dynamicToolSchema,
  instructionModeSchema,
  promptInputSchema,
  SESSION_MCP_SERVERS_MAX,
  sessionMcpServerSchema,
  settingsUpdateResultSchema,
  threadSettingsUpdateFieldsSchema,
} from "@zana-ai/zcc-domain/thread-runtime";
import { z } from "zod";
import { bridgeExecutionOptionsSchema } from "./execution-options.js";

/**
 * Canonical runtime → bridge request methods. One vocabulary for every
 * provider: a bridge maps these to its provider's native dialect internally
 * (codex `thread/stop` → `turn/interrupt`, `thread/discard` →
 * `thread/archive`, …). Methods gated by a handshake capability are simply
 * never sent to a bridge that did not advertise them.
 */
export const BRIDGE_REQUEST_METHODS = {
  initialize: "initialize",
  modelList: "model/list",
  providerHealth: "provider/health",
  providerUsage: "provider/usage",
  providerInstallationStatus: "provider/installation/status",
  providerInstallationRun: "provider/installation/run",
  threadStart: "thread/start",
  threadResume: "thread/resume",
  threadFork: "thread/fork",
  threadStop: "thread/stop",
  threadDiscard: "thread/discard",
  threadNameSet: "thread/name/set",
  threadArchive: "thread/archive",
  threadUnarchive: "thread/unarchive",
  threadGoalClear: "thread/goal/clear",
  threadBackgroundTaskStop: "thread/backgroundTask/stop",
  threadSettings: "thread/settings",
  turnStart: "turn/start",
  turnSteer: "turn/steer",
  skillsConfigure: "skills/configure",
} as const;

export type BridgeRequestMethod =
  (typeof BRIDGE_REQUEST_METHODS)[keyof typeof BRIDGE_REQUEST_METHODS];

export const bridgeRequestMethodValues = Object.values(
  BRIDGE_REQUEST_METHODS,
) as readonly BridgeRequestMethod[];

/**
 * Whether a session is a human-driven (`interactive`) or non-interactive worker
 * (`automated`) session. Bridges that cannot prove automated isolation reject
 * the automated session before starting a provider process. Absent or unknown
 * values parse as absent (interactive).
 */
export const sessionKindSchema = z.enum(["interactive", "automated"]);

const sessionConstructionFields = {
  sessionKind: sessionKindSchema.optional().catch(undefined),
  providerId: z.string().min(1).optional(),
  threadId: z.string().min(1),
  cwd: z.string().min(1),
  options: bridgeExecutionOptionsSchema,
  dynamicTools: z.array(dynamicToolSchema).optional(),
  mcpServers: z.array(sessionMcpServerSchema).max(SESSION_MCP_SERVERS_MAX).optional(),
  disallowedTools: z.array(z.string().min(1)).optional(),
  instructionMode: instructionModeSchema,
};

export const modelListParamsSchema = z
  .object({
    cwd: z.string().min(1).optional(),
    /**
     * Background refresh. A bridge with a cheap list command must not start a
     * provider session: it answers from that listing (flagged `detail: "basic"`)
     * or fails so the caller keeps its previous catalog. A bridge without one
     * may ignore `lazy` and return a full result; the host then stops
     * requesting lazy for that provider.
     */
    lazy: z.boolean().optional(),
  })
  .passthrough();

export const threadStartParamsSchema = z
  .object({
    ...sessionConstructionFields,
    input: z.array(promptInputSchema).optional(),
  })
  .passthrough();

export const threadResumeParamsSchema = z
  .object({
    ...sessionConstructionFields,
    providerThreadId: z.string().min(1),
    /**
     * Strict resume. The bridge must restore the provider's own session
     * history or fail: no fresh-session fallback, no "continuing fresh"
     * warning. Requires a bridge that natively loads sessions.
     */
    requireNativeLoad: z.literal(true).optional(),
  })
  .passthrough();

export const threadForkParamsSchema = z
  .object({
    ...sessionConstructionFields,
    sourceProviderThreadId: z.string().min(1),
    /**
     * Absent means fork at the tip. Bridges whose handshake advertises
     * `fork: "tip"` reject a request carrying a checkpoint instead of
     * silently cloning more history than the zcc timeline shows.
     */
    sourceProviderCheckpointId: z.string().min(1).optional(),
  })
  .passthrough();

export const threadStopParamsSchema = z
  .object({
    threadId: z.string().min(1),
    providerThreadId: z.string().min(1),
    /**
     * "interrupt" stops an active turn and settles it as interrupted.
     * "release" detaches an idle session so its resources can be reclaimed;
     * it must never fabricate an interruption. One verb serving both intents
     * is the #1584 incident — the field is required.
     */
    intent: z.enum(["interrupt", "release"]),
    /** Non-null when the stop interrupts an active provider turn. */
    activeTurnId: z.string().min(1).nullable(),
  })
  .passthrough();

const threadRefParams = z
  .object({
    threadId: z.string().min(1),
    providerThreadId: z.string().min(1),
  })
  .passthrough();

export const threadDiscardParamsSchema = threadRefParams;
export const threadArchiveParamsSchema = threadRefParams;
export const threadUnarchiveParamsSchema = threadRefParams;
export const threadGoalClearParamsSchema = threadRefParams;

/** Stops one running background task; its completion arrives as a delta. */
export const threadBackgroundTaskStopParamsSchema = z
  .object({
    threadId: z.string().min(1),
    providerThreadId: z.string().min(1),
    providerItemId: z.string().min(1),
  })
  .passthrough();

/**
 * Changes the permission policy of a live session without a prompt (gated by
 * the `threadSettings` capability). `options` is the FULL permission option
 * set because bridges diff every field. The result is the shared
 * {@link settingsUpdateResultSchema}; the bridge is idempotent on
 * `(threadId, revision)` and reports the exact approval ids it cancelled.
 */
export const threadSettingsParamsSchema = threadSettingsUpdateFieldsSchema
  .extend({
    threadId: z.string().min(1),
    providerThreadId: z.string().min(1),
  })
  .passthrough();
export const threadSettingsResultSchema = settingsUpdateResultSchema;

export const threadNameSetParamsSchema = z
  .object({
    threadId: z.string().min(1),
    providerThreadId: z.string().min(1),
    title: z.string().min(1),
  })
  .passthrough();

const turnInputFields = {
  threadId: z.string().min(1),
  providerThreadId: z.string().min(1),
  input: z.array(promptInputSchema),
  clientRequestId: clientTurnRequestIdSchema,
  options: bridgeExecutionOptionsSchema,
};

export const turnStartParamsSchema = z.object(turnInputFields).passthrough();

export const turnSteerParamsSchema = z
  .object({
    ...turnInputFields,
    expectedTurnId: z.string().min(1),
  })
  .passthrough();

/**
 * One staged skill root: an absolute directory the bridge hands to its
 * provider, plus the skills it contains. `skills` is always present (empty for
 * providers whose native form discovers skills from the directory itself);
 * only providers that must name skills inline — ACP, which lists them in the
 * session instructions — read it.
 */
export const skillsConfigureRootSchema = z
  .object({
    id: z.string().min(1),
    path: z.string().min(1),
    skills: z.array(
      z
        .object({
          name: z.string().min(1),
          description: z.string(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export type SkillsConfigureRoot = z.infer<typeof skillsConfigureRootSchema>;

/**
 * The canonical skill-injection payload. One shape for every provider: the
 * staged roots plus their skills. Each bridge transforms a root into its
 * provider's native form (a Claude local plugin, a codex extra skills root, a
 * pi additional skill path, an ACP prompt listing) — the per-provider shapes
 * never cross the wire.
 */
export const skillsConfigureParamsSchema = z
  .object({
    roots: z.array(skillsConfigureRootSchema),
  })
  .passthrough();

export type SkillsConfigureParams = z.infer<typeof skillsConfigureParamsSchema>;

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

/** Result of thread/start, thread/resume, and thread/fork. */
export const threadIdentityResultSchema = z
  .object({
    providerThreadId: z.string().min(1),
    /** Refines the handshake's `sessionRestore` for this session. */
    sessionRestorable: z.boolean().optional(),
    /**
     * thread/resume with requireNativeLoad: true when the provider session was
     * natively reloaded. Absent means false.
     */
    nativeLoaded: z.boolean().optional(),
  })
  .passthrough();

export type ThreadIdentityResult = z.infer<typeof threadIdentityResultSchema>;

export const modelListResultSchema = z
  .object({
    models: z.array(availableModelSchema),
    selectedOnlyModels: z.array(availableModelSchema).default([]),
    /** `basic`: ids only, no per-model reasoning or mode detail. */
    detail: z.literal("basic").optional(),
    acpMode: z.object({
      currentValue: z.string().optional(),
      options: z.array(z.object({ value: z.string(), name: z.string().optional() })),
    }).optional(),
  })
  .passthrough();

export type ModelListResult = z.infer<typeof modelListResultSchema>;
