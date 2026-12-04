/**
 * The one ProviderAdapter for protocol-pure bridges.
 *
 * A bridge that speaks the canonical Provider Bridge Protocol
 * (@zana-ai/zcc-provider-bridge-protocol) needs no bespoke adapter: commands map to
 * canonical methods, events arrive as already-translated ThreadEvents, and
 * session-behavior capabilities come from the initialize handshake — captured
 * here per process and consulted for gated methods, so a method a bridge did
 * not advertise is never sent.
 *
 * This adapter never diffs execution options (`classifyExecutionSettingsChange`
 * always reports "live"): options ride every command and the bridge
 * reconciles internally, reporting any session rebuild via the mandatory
 * `session/replaced` notification.
 */
import type {
  ProviderCapabilities,
  ProviderFork,
  ThreadEvent,
} from "@zana-ai/zcc-domain/thread-runtime";
import { PROVIDER_FORK_VALUES } from "@zana-ai/zcc-domain/thread-runtime";
import { pendingInteractionPayloadSchema } from "@zana-ai/zcc-domain/thread-runtime";
import {
  BRIDGE_INBOUND_REQUEST_METHODS,
  BRIDGE_NOTIFICATION_METHODS,
  BRIDGE_REQUEST_METHODS,
  bridgeCapabilitiesSchema,
  initializeResultSchema,
  negotiateGrammarVersion,
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
  THREAD_DELTA_NOTIFICATION_METHOD,
  threadDeltaNotificationParamsSchema,
  providerRecoveryNotificationSchema,
  type BridgeCapabilities,
  type ProviderRecoveryNotification,
  type SkillsConfigureRoot,
} from "@zana-ai/zcc-provider-bridge-protocol";
import {
  ASSEMBLER_GRAMMAR_VERSIONS,
  createDeltaAssembler,
} from "@zana-ai/zcc-provider-bridge-protocol/assembler";
import { z } from "zod";
import type {
  AdapterCommand,
  ProviderAdapter,
  ProviderExecutionContext,
} from "./provider-adapter.js";
import type {
  DecodedInteractiveRequest,
  DecodedToolCallRequest,
  ProviderCommandPlan,
  ProviderInboundRequest,
  ProviderInteractiveResponse,
  ProviderPostInitializeRequest,
  ProviderRuntimeEvent,
  BuildInteractiveResponseArgs,
} from "@zana-ai/zcc-provider-bridge-protocol/bridge-kit";
import { decodeNormalizedProviderToolCallRequest } from "@zana-ai/zcc-provider-bridge-protocol/bridge-kit";
import { noPreparedProviderCommandDispatch } from "./provider-adapter.js";
import { parseAvailableModelList } from "./shared/available-models.js";
import type { AgentRuntimeSkillRoot } from "./types.js";

/**
 * A bridge adapter is built from the provider's DECLARED capabilities, which
 * name the fork ladder directly ({@link ProviderFork}) rather than the two
 * booleans clients gate on. The adapter projects those booleans onto its
 * public {@link ProviderAdapter.capabilities}, and keeps the ladder to bound
 * what the initialize handshake may claim.
 */
export interface BridgeAdapterCapabilities
  extends Omit<ProviderCapabilities, "supportsFork" | "supportsSessionRewind"> {
  fork: ProviderFork;
}

export interface BridgeProtocolAdapterOptions {
  id: string;
  displayName: string;
  capabilities: BridgeAdapterCapabilities;
  process: { command: string; args: string[]; env?: Record<string, string> };
  /**
   * Provider-scoped options merged under `options.providerOptions` on every
   * session and turn command (per-command values win). The transitional
   * delivery path for data the provider's bridge needs but core does not
   * interpret — e.g. the ACP launch spec.
   */
  staticProviderOptions?: Record<string, unknown>;
}

const threadIdentityNotificationParamsSchema = z
  .object({
    threadId: z.string().min(1),
    providerThreadId: z.string().min(1),
    sessionRestorable: z.boolean().optional(),
  })
  .passthrough();

const threadOpenWorkNotificationParamsSchema = z
  .object({ threadId: z.string().min(1), open: z.boolean() })
  .passthrough();

const sessionReplacedNotificationParamsSchema = z
  .object({
    threadId: z.string().min(1),
    providerThreadId: z.string().min(1).nullable(),
    reason: z.string().min(1),
    contextLost: z.boolean().default(false),
  })
  .passthrough();

const errorNotificationParamsSchema = z
  .object({
    threadId: z.string().min(1).optional(),
    providerThreadId: z.string().min(1).optional(),
    message: z.string().min(1),
  })
  .passthrough();

const interactionRequestParamsSchema = z.object({
  providerThreadId: z.string().min(1),
  threadId: z.string().min(1).optional(),
  turnId: z.union([z.string().min(1), z.null()]),
  payload: pendingInteractionPayloadSchema,
  providerNativeIds: z.boolean().optional(),
});

const providerNativeIdsParamsSchema = z
  .object({ providerNativeIds: z.boolean().optional() })
  .passthrough();

/**
 * Execution options → canonical wire options. Core execution fields map
 * one-to-one; every field the shared context still carries for a specific
 * provider travels in the opaque `providerOptions` bag so nothing is lost
 * while the migration is in flight.
 */
function toBridgeWireOptions(
  options: ProviderExecutionContext,
  staticProviderOptions?: Record<string, unknown>,
): Record<string, unknown> {
  const {
    model,
    serviceTier,
    reasoningLevel,
    instructions,
    envVars,
    permissionMode,
    permissionScope,
    approvalReviewer,
    permissionEscalation,
    skillRoots: _skillRoots,
    ...providerFlavored
  } = options;
  const providerOptions = {
    ...staticProviderOptions,
    ...(options.providerOptions ?? {}),
    ...Object.fromEntries(
      Object.entries(providerFlavored).filter(
        ([key, value]) => key !== "providerOptions" && value !== undefined,
      ),
    ),
  };
  return {
    ...(model !== undefined ? { model } : {}),
    ...(serviceTier !== undefined ? { serviceTier } : {}),
    ...(reasoningLevel !== undefined ? { reasoningLevel } : {}),
    ...(instructions !== undefined ? { instructions } : {}),
    ...(envVars !== undefined ? { envVars } : {}),
    permissionMode,
    permissionScope,
    approvalReviewer,
    permissionEscalation,
    ...(Object.keys(providerOptions).length > 0 ? { providerOptions } : {}),
  };
}

/**
 * Provider-flavored skill roots → the canonical `skills/configure` roots. The
 * runtime has already filtered the roots to the target provider, so each root
 * contributes the one directory its provider consumes; ACP additionally names
 * its skills because they ride the session instructions rather than a scanned
 * directory.
 */
function toBridgeSkillRoots(
  skillRoots: readonly AgentRuntimeSkillRoot[],
): SkillsConfigureRoot[] {
  return skillRoots.map((skillRoot) => ({
    id: skillRoot.id,
    path:
      skillRoot.providerId === "claude-code"
        ? skillRoot.localPluginPath
        : skillRoot.skillDirectoryRootPath,
    skills:
      skillRoot.providerId === "acp"
        ? skillRoot.skills.map((skill) => ({
            name: skill.name,
            description: skill.description,
          }))
        : [],
  }));
}

export function createBridgeProtocolAdapter(
  options: BridgeProtocolAdapterOptions,
): ProviderAdapter {
  let handshake: BridgeCapabilities = bridgeCapabilitiesSchema.parse({});
  const { fork: declaredFork, ...declaredCapabilities } = options.capabilities;
  const capabilities: ProviderCapabilities = {
    ...declaredCapabilities,
    supportsFork: declaredFork !== "none",
    supportsSessionRewind: declaredFork === "checkpoint",
  };
  const deltaAssembler = createDeltaAssembler({ providerId: options.id });
  /**
   * The operative fork ladder: the declaration is a ceiling and the handshake
   * may only narrow it, so the effective value is whichever of the two sits
   * lower on the ordinal ladder. A bridge that claims more than its provider
   * declared is held to the declaration.
   */
  function effectiveFork(): ProviderFork {
    return PROVIDER_FORK_VALUES.indexOf(handshake.fork) <
      PROVIDER_FORK_VALUES.indexOf(declaredFork)
      ? handshake.fork
      : declaredFork;
  }
  // Last `thread/openWork` value per zcc thread. Level-triggered, so a missed
  // intermediate notification cannot strand the runtime on a stale answer.
  const threadIdsWithOpenWork = new Set<string>();

  function gate(
    capability: keyof BridgeCapabilities & string,
    plan: ProviderCommandPlan,
  ): ProviderCommandPlan {
    if (handshake[capability] === true) {
      return plan;
    }
    return { kind: "noop", reason: `${capability} not advertised` };
  }

  const adapter: ProviderAdapter = {
    id: options.id,
    displayName: options.displayName,
    capabilities,
    // The handshake owns approval-policy placement; before it completes the
    // runtime-owned default is the safe reading (every request re-checked).
    get approvalEnforcedBy() {
      return handshake.approvalEnforcedBy;
    },
    process: options.process,

    // Options ride every command; the bridge reconciles internally.
    classifyExecutionSettingsChange: () => "live",

    buildCommandPlan(command: AdapterCommand): ProviderCommandPlan {
      switch (command.type) {
        case "initialize":
          // The real initialize runs as a post-initialize request so the
          // handshake result can be captured (the plain initialize path
          // discards results).
          return { kind: "noop", reason: "initialize handled post-spawn" };
        case "model/list":
          return {
            kind: "request",
            method: BRIDGE_REQUEST_METHODS.modelList,
            params: {
              ...(command.cwd !== undefined ? { cwd: command.cwd } : {}),
              ...(command.lazy === true ? { lazy: true } : {}),
              // Model listing has no session to carry providerOptions, so the
              // provider-scoped statics (e.g. the ACP launch spec the bridge
              // resolves its list command from) ride the request directly.
              ...(options.staticProviderOptions !== undefined
                ? { providerOptions: options.staticProviderOptions }
                : {}),
            },
          };
        case "provider/health":
          return {
            kind: "request",
            method: BRIDGE_REQUEST_METHODS.providerHealth,
            params: {
              providerId: options.id,
              ...(command.cwd !== undefined ? { cwd: command.cwd } : {}),
              ...(options.staticProviderOptions !== undefined
                ? { providerOptions: options.staticProviderOptions }
                : {}),
            },
          };
        case "skills/configure":
          return {
            kind: "request",
            method: BRIDGE_REQUEST_METHODS.skillsConfigure,
            params: { roots: toBridgeSkillRoots(command.skillRoots) },
          };
        case "thread/start":
          return {
            kind: "request",
            method: BRIDGE_REQUEST_METHODS.threadStart,
            params: {
              providerId: options.id,
              threadId: command.threadId,
              cwd: command.cwd,
              ...(command.input !== undefined ? { input: command.input } : {}),
              options: toBridgeWireOptions(
                command.options,
                options.staticProviderOptions,
              ),
              ...(command.dynamicTools !== undefined
                ? { dynamicTools: command.dynamicTools }
                : {}),
              ...(command.mcpServers !== undefined
                ? { mcpServers: command.mcpServers }
                : {}),
              ...(command.disallowedTools !== undefined
                ? { disallowedTools: command.disallowedTools }
                : {}),
              instructionMode: command.instructionMode,
              ...(command.sessionKind !== undefined
                ? { sessionKind: command.sessionKind }
                : {}),
            },
          };
        case "thread/resume":
          return {
            kind: "request",
            method: BRIDGE_REQUEST_METHODS.threadResume,
            params: {
              providerId: options.id,
              threadId: command.threadId,
              cwd: command.cwd,
              providerThreadId: command.providerThreadId,
              options: toBridgeWireOptions(
                command.options,
                options.staticProviderOptions,
              ),
              ...(command.dynamicTools !== undefined
                ? { dynamicTools: command.dynamicTools }
                : {}),
              ...(command.mcpServers !== undefined
                ? { mcpServers: command.mcpServers }
                : {}),
              ...(command.disallowedTools !== undefined
                ? { disallowedTools: command.disallowedTools }
                : {}),
              instructionMode: command.instructionMode,
              ...(command.sessionKind !== undefined
                ? { sessionKind: command.sessionKind }
                : {}),
              ...(command.requireNativeLoad === true
                ? { requireNativeLoad: true as const }
                : {}),
            },
          };
        case "thread/fork": {
          // Without this gate a bridge that cannot fork (or can only fork at
          // the tip) is sent the request anyway and answers however it likes —
          // ACP rejects a checkpoint fork with FORK_CHECKPOINT_UNSUPPORTED,
          // but a bridge that never advertised fork at all has no obligation
          // to reject and may silently hand back a fresh, empty session.
          const fork = effectiveFork();
          if (fork === "none") {
            throw new Error(
              `Provider "${options.id}" does not support forking a thread`,
            );
          }
          if (
            fork === "tip" &&
            command.sourceProviderCheckpointId !== undefined
          ) {
            throw new Error(
              `Provider "${options.id}" can only fork at the end of a session, not from an earlier point in it`,
            );
          }
          return {
            kind: "request",
            method: BRIDGE_REQUEST_METHODS.threadFork,
            params: {
              providerId: options.id,
              threadId: command.threadId,
              cwd: command.cwd,
              sourceProviderThreadId: command.sourceProviderThreadId,
              ...(command.sourceProviderCheckpointId !== undefined
                ? {
                    sourceProviderCheckpointId:
                      command.sourceProviderCheckpointId,
                  }
                : {}),
              options: toBridgeWireOptions(
                command.options,
                options.staticProviderOptions,
              ),
              ...(command.dynamicTools !== undefined
                ? { dynamicTools: command.dynamicTools }
                : {}),
              ...(command.mcpServers !== undefined
                ? { mcpServers: command.mcpServers }
                : {}),
              ...(command.disallowedTools !== undefined
                ? { disallowedTools: command.disallowedTools }
                : {}),
              instructionMode: command.instructionMode,
              ...(command.sessionKind !== undefined
                ? { sessionKind: command.sessionKind }
                : {}),
            },
          };
        }
        case "turn/start":
          return {
            kind: "request",
            method: BRIDGE_REQUEST_METHODS.turnStart,
            params: {
              threadId: command.threadId,
              providerThreadId: command.providerThreadId,
              input: command.input,
              clientRequestId: command.clientRequestId,
              options: toBridgeWireOptions(
                command.options,
                options.staticProviderOptions,
              ),
            },
          };
        case "turn/steer":
          return {
            kind: "request",
            method: BRIDGE_REQUEST_METHODS.turnSteer,
            params: {
              threadId: command.threadId,
              providerThreadId: command.providerThreadId,
              // Events carry assembled ids; provider commands need the native
              // turn identity that produced those events.
              expectedTurnId: deltaAssembler.getProviderTurnId(command.threadId, command.expectedTurnId)
                ?? command.expectedTurnId,
              input: command.input,
              clientRequestId: command.clientRequestId,
              options: toBridgeWireOptions(
                command.options,
                options.staticProviderOptions,
              ),
            },
          };
        case "thread/stop":
          return {
            kind: "request",
            method: BRIDGE_REQUEST_METHODS.threadStop,
            params: {
              threadId: command.threadId,
              providerThreadId: command.providerThreadId,
              // The adapter command predates the daemon-level intent split;
              // a stop with an active turn is an interrupt, an idle stop is
              // a release. Phase 2a threads the daemon's explicit intent
              // through instead.
              intent: command.activeTurnId !== null ? "interrupt" : "release",
              activeTurnId: command.activeTurnId === null ? null
                : deltaAssembler.getProviderTurnId(command.threadId, command.activeTurnId)
                  ?? command.activeTurnId,
            },
          };
        case "thread/discard":
          return {
            kind: "request",
            method: BRIDGE_REQUEST_METHODS.threadDiscard,
            params: {
              threadId: command.threadId,
              providerThreadId: command.providerThreadId,
            },
          };
        case "thread/name/set":
          return gate("threadRename", {
            kind: "request",
            method: BRIDGE_REQUEST_METHODS.threadNameSet,
            params: {
              threadId: command.threadId,
              providerThreadId: command.providerThreadId,
              title: command.title,
            },
          });
        case "thread/archive":
          return gate("threadArchive", {
            kind: "request",
            method: BRIDGE_REQUEST_METHODS.threadArchive,
            params: {
              threadId: command.threadId,
              providerThreadId: command.providerThreadId,
            },
          });
        case "thread/unarchive":
          return gate("threadArchive", {
            kind: "request",
            method: BRIDGE_REQUEST_METHODS.threadUnarchive,
            params: {
              threadId: command.threadId,
              providerThreadId: command.providerThreadId,
            },
          });
        case "thread/settings":
          return gate("threadSettings", {
            kind: "request",
            method: BRIDGE_REQUEST_METHODS.threadSettings,
            params: {
              threadId: command.threadId,
              providerThreadId: command.providerThreadId,
              revision: command.revision,
              ...(command.fromMode !== undefined
                ? { fromMode: command.fromMode }
                : {}),
              options: command.options,
            },
          });
        case "thread/goal/clear":
          return gate("threadGoalClear", {
            kind: "request",
            method: BRIDGE_REQUEST_METHODS.threadGoalClear,
            params: {
              threadId: command.threadId,
              providerThreadId: command.providerThreadId,
            },
          });
        case "thread/backgroundTask/stop": {
          const providerItemId = deltaAssembler.getProviderItemId(
            command.threadId,
            command.itemId,
          );
          if (providerItemId === undefined) {
            return { kind: "noop", reason: "unknown background task item" };
          }
          return gate("backgroundTaskStop", {
            kind: "request",
            method: BRIDGE_REQUEST_METHODS.threadBackgroundTaskStop,
            params: {
              threadId: command.threadId,
              providerThreadId: command.providerThreadId,
              providerItemId,
            },
          });
        }
      }
    },

    buildPostInitializeRequests(): readonly ProviderPostInitializeRequest[] {
      return [
        {
          required: true,
          plan: {
            kind: "request",
            method: BRIDGE_REQUEST_METHODS.initialize,
            params: {
              protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
              client: { name: "zcc", version: "1.0.0" },
              grammarVersions: ASSEMBLER_GRAMMAR_VERSIONS,
            },
          },
          onResult(result) {
            const parsed = initializeResultSchema.safeParse(result);
            if (!parsed.success) {
              throw new Error(
                `Provider bridge "${options.id}" answered initialize with a malformed result.`,
              );
            }
            if (parsed.data.protocolVersion !== PROVIDER_BRIDGE_PROTOCOL_VERSION) {
              throw new Error(
                `Provider bridge "${options.id}" speaks Provider Bridge Protocol version ${parsed.data.protocolVersion}, but this runtime requires version ${PROVIDER_BRIDGE_PROTOCOL_VERSION}.`,
              );
            }
            const grammarVersion = negotiateGrammarVersion(
              ASSEMBLER_GRAMMAR_VERSIONS,
              parsed.data.capabilities.grammarVersions,
            );
            if (grammarVersion === null) {
              const [bridgeMin, bridgeMax] = parsed.data.capabilities.grammarVersions;
              const [runtimeMin, runtimeMax] = ASSEMBLER_GRAMMAR_VERSIONS;
              throw new Error(
                `Provider bridge "${options.id}" speaks thread/delta grammar versions ${bridgeMin}-${bridgeMax}, but this runtime assembles versions ${runtimeMin}-${runtimeMax}.`,
              );
            }
            handshake = parsed.data.capabilities;
          },
        },
      ];
    },

    prepareTurnStart: noPreparedProviderCommandDispatch,

    /**
     * The bridge is the only side that knows about provider work zcc models as
     * something other than a background task (codex's native subagents are
     * tool calls). It reports the current value with `thread/openWork`; a
     * bridge that never sends it reads as no open work.
     */
    hasOpenThreadWork({ threadId }): boolean {
      return threadIdsWithOpenWork.has(threadId);
    },

    parseModelListResult: parseAvailableModelList,

    translateEvent(event: ProviderRuntimeEvent): ThreadEvent[] {
      const method = event.method;
      if (method === THREAD_DELTA_NOTIFICATION_METHOD) {
        const parsed = threadDeltaNotificationParamsSchema.safeParse(
          event.params,
        );
        if (!parsed.success) {
          return [];
        }
        return deltaAssembler.assemble({
          threadId: parsed.data.threadId,
          deltas: parsed.data.deltas,
        });
      }
      if (method === BRIDGE_NOTIFICATION_METHODS.threadIdentity) {
        const parsed = threadIdentityNotificationParamsSchema.safeParse(
          event.params,
        );
        if (!parsed.success) {
          return [];
        }
        return [
          {
            type: "thread/identity",
            threadId: parsed.data.threadId,
            providerThreadId: parsed.data.providerThreadId,
            scope: { kind: "thread" },
          },
        ];
      }
      if (method === BRIDGE_NOTIFICATION_METHODS.sessionReplaced) {
        const parsed = sessionReplacedNotificationParamsSchema.safeParse(
          event.params,
        );
        if (!parsed.success || parsed.data.providerThreadId === null) {
          return [];
        }
        return [
          {
            type: "provider/warning",
            threadId: parsed.data.threadId,
            providerThreadId: parsed.data.providerThreadId,
            category: "general",
            summary: parsed.data.contextLost
              ? "Provider session was replaced; provider-side context was lost."
              : "Provider session was replaced.",
            details: parsed.data.reason,
            scope: { kind: "thread" },
          },
        ];
      }
      if (method === BRIDGE_NOTIFICATION_METHODS.threadOpenWork) {
        // Not a timeline event: it only updates the reaper's view of whether
        // stopping this thread would destroy live provider work.
        const parsed = threadOpenWorkNotificationParamsSchema.safeParse(
          event.params,
        );
        if (parsed.success) {
          if (parsed.data.open) {
            threadIdsWithOpenWork.add(parsed.data.threadId);
          } else {
            threadIdsWithOpenWork.delete(parsed.data.threadId);
          }
        }
        return [];
      }
      if (method === BRIDGE_NOTIFICATION_METHODS.error) {
        const parsed = errorNotificationParamsSchema.safeParse(event.params);
        if (
          !parsed.success ||
          parsed.data.threadId === undefined ||
          parsed.data.providerThreadId === undefined
        ) {
          return [];
        }
        return [
          {
            type: "provider/warning",
            threadId: parsed.data.threadId,
            providerThreadId: parsed.data.providerThreadId,
            category: "general",
            summary: parsed.data.message,
            scope: { kind: "thread" },
          },
        ];
      }
      // provider/raw is droppable diagnostics by contract; anything else is
      // forward skew from a newer bridge and is ignored the same way.
      return [];
    },

    // Canonical bridges emit turn/input/accepted and session-lifecycle events
    // themselves; the adapter synthesizes nothing.
    translateAcceptedCommand: () => [],

    decodeRecoveryHint(
      event: ProviderRuntimeEvent,
    ): ProviderRecoveryNotification | null {
      if (event.method !== BRIDGE_NOTIFICATION_METHODS.providerRecovery) {
        return null;
      }
      const parsed = providerRecoveryNotificationSchema.safeParse(event.params);
      if (!parsed.success) {
        return null;
      }
      return {
        ...(parsed.data.threadId === undefined
          ? {}
          : { threadId: parsed.data.threadId }),
        kind: parsed.data.kind,
        message: parsed.data.message,
        retryable: parsed.data.retryable,
      };
    },

    decodeToolCallRequest(
      request: ProviderInboundRequest,
    ): DecodedToolCallRequest | null {
      if (typeof request.id !== "string" && typeof request.id !== "number") {
        return null;
      }
      const decoded = decodeNormalizedProviderToolCallRequest(
        request.id,
        request.method,
        request.params,
      );
      if (decoded === null) {
        return decoded;
      }
      const marker = providerNativeIdsParamsSchema.safeParse(request.params);
      if (
        marker.success !== true ||
        marker.data.providerNativeIds !== true ||
        decoded.threadId === undefined
      ) {
        return decoded;
      }
      return {
        ...decoded,
        turnId:
          decoded.turnId === null
            ? null
            : (deltaAssembler.getBbTurnId(decoded.threadId, decoded.turnId) ??
              decoded.turnId),
        callId:
          deltaAssembler.getBbItemId(decoded.threadId, decoded.callId) ??
          decoded.callId,
      };
    },

    decodeInteractiveRequest(
      request: ProviderInboundRequest,
    ): DecodedInteractiveRequest | null {
      if (
        request.method !== BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest ||
        (typeof request.id !== "string" && typeof request.id !== "number")
      ) {
        return null;
      }
      const parsed = interactionRequestParamsSchema.safeParse(request.params);
      if (!parsed.success) {
        return null;
      }
      const { providerNativeIds, threadId, ...decoded } = parsed.data;
      let turnId = decoded.turnId;
      let payload = decoded.payload;
      if (providerNativeIds === true && threadId !== undefined) {
        turnId =
          turnId === null
            ? null
            : (deltaAssembler.getBbTurnId(threadId, turnId) ?? turnId);
        if (payload.kind === "approval") {
          payload = {
            ...payload,
            subject: {
              ...payload.subject,
              itemId:
                deltaAssembler.getBbItemId(threadId, payload.subject.itemId) ??
                payload.subject.itemId,
            },
          };
        }
      }
      return {
        requestId: request.id,
        method: request.method,
        providerThreadId: decoded.providerThreadId,
        turnId,
        payload,
        ...(threadId ? { threadId } : {}),
      };
    },

    buildInteractiveResponse(
      args: BuildInteractiveResponseArgs,
    ): ProviderInteractiveResponse {
      // The wire response IS the canonical resolution. The cast is a genuine
      // boundary: PendingInteractionResolution is plain JSON data but TS
      // cannot prove assignability into the recursive wire-response type.
      return args.resolution as unknown as ProviderInteractiveResponse;
    },
  };

  return adapter;
}
