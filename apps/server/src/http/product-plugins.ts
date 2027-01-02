import { bridgeLaunchForProvider, getThreadProvider } from '../services/threads/thread-provider-catalog.js';
import { resolveThreadProviderDefault } from '@zana-ai/zcc-domain/launch-provider';
import { normalizePortableAttachments } from '../services/projects/portable-attachments.js';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { appendPluginMessageOnce } from './plugin-message-delivery.js';
import {
  createPluginService,
  defaultBundledRoot,
  toPluginAppSnapshot,
  type PluginService,
  type PluginServiceOptions
} from '../plugins/plugin-service.js';
import {
  appendConversationThreadEvent,
  getConversationThread,
  getEnvironment,
  getPrimaryHost,
  getThreadExecutionState,
  listConversationThreadEventsWindow,
  queryConversationThreads
} from '@zana-ai/zcc-db';
import {
  archiveConversation,
  forkConversation,
  sendConversationTurn,
  stopConversation,
  unarchiveConversation
} from '../services/threads/conversation-lifecycle.js';
import { createQueuedMessage, listQueuedMessages } from '../services/threads/queued-messages.js';
import { createConversationFromRequest } from '../services/threads/conversation-create.js';
import { REMOTE_HOST_DAEMON_REQUIRED, REMOTE_HOST_DAEMON_REQUIRED_MESSAGE } from '../services/threads/remote-tool-proxy.js';
import {
  readConversationPluginMetadata,
  updateConversationPluginMetadata
} from '../services/threads/conversation-plugin-metadata.js';
import { listThreadProviders } from '../services/threads/thread-provider-catalog.js';
import { serverThreads } from '../services/providers/server-threads.js';
import { recoverServerPlacedThreads } from '../services/threads/server-placed-thread.js';
import { selectModelCatalogPrewarmProviders } from '../services/threads/model-catalog-prewarm.js';
import type { ProductHttpContext } from './product-context.js';
import { conversationThreadOutput } from '../plugins/thread-events.js';
import { readHostFile } from './files-via-host.js';
import type { PluginSdkInboxPushArgs, PluginSdkProject, PluginSdkThreadSummary } from '@zana-ai/zcc-plugin-sdk/server';
import { resolvePluginDefaultExecutionOptions, overlayCustomModels } from '../services/threads/thread-execution-options.js';
import { readLastThreadExecution } from '../services/threads/thread-last-execution.js';
import { asControlResult, callControlAsProductServer } from './cli-agent-ops.js';
import type { Persona, PersonaInput, Project, TeamInput } from '@zana-ai/zcc-domain/product';
import { isProjectColor } from '@zana-ai/zcc-domain/project-colors';
import { projectSources } from '@zana-ai/zcc-domain/project';
import { listPublicHosts } from '../services/hosts/host-public.js';
import { harnessEffectiveDefault, harnessVerifyBundle } from './harness-via-rpc.js';
import { listJsonFiles } from './disk-json.js';
import {
  AI_HARNESS_SETTINGS_HINT,
  PLUGIN_AI_HARNESS_SETTINGS_HINT,
  PluginSpawnHarnessError,
  pluginProviderAvailable,
  resolvePluginSpawnProvider
} from './plugin-thread-spawn.js';
import { pluginEffectiveHarnessDefault, productPluginSpawnRouting } from './plugin-harness-routing.js';
import { slashPlanPromptInput } from './plugin-thread-routing.js';
import { ThreadCreateError } from './thread-create.js';
import { resolveProjectHost } from './project-host.js';
import { InteractionService } from '../services/interactions/interaction-service.js';
import { startInteractionMaintenance } from '../services/interactions/interaction-maintenance.js';
import { recordConversationInput } from './record-conversation.js';
import { attributedPromptInput } from '../plugins/plugin-message-source.js';
import { describeSandboxUnavailable } from '../plugins/plugin-sandbox.js';

export async function productPushInbox(
  ctx: Pick<ProductHttpContext, 'projects' | 'inbox'>,
  args: PluginSdkInboxPushArgs & { pluginId: string }
): Promise<{ id: string }> {
  const project = ctx.projects.list().find((row) => row.id === args.projectId);
  if (!project) throw new Error('unrecognized projectId');
  const input = {
    projectId: args.projectId,
    projectLabel: project.name,
    comments: args.comments,
    extensionSource: { extensionId: args.pluginId },
    ...(args.offerAgentFix === true && { offerAgentFix: true as const }),
    ...(args.notify === 'loud' && { notify: args.notify })
  };
  // Only the host chooses the namespace. A plugin cannot suppress another producer's alert.
  const entry = args.requestId
    ? await ctx.inbox.appendOnce({
        ...input,
        dedupeKey: 'plugin:' + createHash('sha256').update(JSON.stringify([args.pluginId, args.requestId])).digest('hex')
      })
    : await ctx.inbox.append(input);
  return { id: entry.id };
}

/** One id per server process, so the notice is posted again on each launch while the sandbox stays unusable. */
const SERVER_BOOT_ID = String(Date.now());

/** #1214 PR 8: one plain-language Inbox notice per boot when the OS sandbox cannot start (the service dedupes per process). */
export async function pushSandboxUnavailableNotice(ctx: Pick<ProductHttpContext, 'projects' | 'inbox'>, reason: string): Promise<void> {
  const project = ctx.projects.list()[0];
  if (!project) { console.warn(`[plugin-sandbox] ${reason}`); return; }
  const { subject, comments } = describeSandboxUnavailable(reason);
  try {
    await ctx.inbox.appendOnce({ projectId: project.id, projectLabel: project.name, subject, comments, dedupeKey: `plugin-sandbox-unavailable:${SERVER_BOOT_ID}`, notify: 'loud' });
  } catch (error) { console.warn('[plugin-sandbox] could not post the unavailable notice', error); }
}

function projectMachineIds(project: Pick<Project, 'id' | 'hostId' | 'path' | 'createdAt' | 'sources'> & { remote?: unknown }, primaryId?: string) {
  return project.remote ? (project.hostId ? [project.hostId] : [])
    : projectSources({ ...project, remote: undefined }, primaryId).map(source => source.hostId);
}

export function productListProjects(
  ctx: Pick<ProductHttpContext, 'projects'> & Partial<Pick<ProductHttpContext, 'db' | 'hostHub'>>
): PluginSdkProject[] {
  const localHostId = ctx.db ? getPrimaryHost(ctx.db)?.id : undefined;
  const hosts = ctx.db && ctx.hostHub ? new Map(listPublicHosts(ctx.db, ctx.hostHub).map(host => [host.id, host])) : null;
  return ctx.projects.list().map((row) => {
    const defaultHostId = row.hostId ?? (row.remote ? undefined : localHostId);
    const sourceIds = projectMachineIds(row, localHostId);
    const executionMachines = hosts ? [...new Set(sourceIds)].flatMap(id => {
      const host = hosts.get(id);
      return host ? [{ id, name: host.name, connected: host.status === 'connected', isDefault: id === defaultHostId }] : [];
    }) : undefined;
    return {
      id: row.id, name: row.name, path: row.path, local: !row.remote && (!row.hostId || row.hostId === localHostId),
      ...(row.icon ? { icon: row.icon } : {}), ...(isProjectColor(row.color) ? { color: row.color } : {}),
      ...(row.quickAgent === true ? { quickAgent: true } : {}), ...(executionMachines ? { executionMachines } : {})
    };
  });
}

/**
 * Forward a plugin's declarative persona/team roster to Electron main's
 * `PersonaTeamRegistry` over the control-plane (plugins run in this separate
 * server process, never in main — Rule 1: main re-authorizes/re-namespaces by
 * `pluginId` on receipt, this call carries no authority of its own). Fire-and-
 * forget to match the synchronous `void` SDK surface; a failure is logged, not
 * thrown, so one bad contribution never crashes plugin load.
 */
export function productRegisterPersonas(
  ctx: Pick<ProductHttpContext, 'dataDir'>,
  pluginId: string,
  personas: readonly PersonaInput[]
): void {
  void callControlAsProductServer(ctx.dataDir, 'product.invoke', {
    method: 'personas.contribute',
    args: [pluginId, personas]
  }).then((value) => {
    const result = asControlResult(value);
    if (!result.ok) console.error(`[plugin:${pluginId}] registerPersonas failed: ${result.message}`);
  }).catch((error: unknown) => {
    console.error(`[plugin:${pluginId}] registerPersonas failed:`, error);
  });
}

export function productRegisterTeams(
  ctx: Pick<ProductHttpContext, 'dataDir'>,
  pluginId: string,
  teams: readonly TeamInput[]
): void {
  void callControlAsProductServer(ctx.dataDir, 'product.invoke', {
    method: 'teams.contribute',
    args: [pluginId, teams]
  }).then((value) => {
    const result = asControlResult(value);
    if (!result.ok) console.error(`[plugin:${pluginId}] registerTeams failed: ${result.message}`);
  }).catch((error: unknown) => {
    console.error(`[plugin:${pluginId}] registerTeams failed:`, error);
  });
}

/**
 * `InteractionService` is keyed by interaction id alone — ownership is
 * enforced here, one level up, so a plugin can only see/ack/cancel its own
 * rows (Rule 1: the service trusts its caller; this is the authorization
 * boundary). A mismatched or missing row reads as NOT_FOUND rather than
 * leaking another plugin's existence.
 */
function ownedInteractionOrThrow(
  service: InteractionService,
  pluginId: string,
  interactionId: string
): import('@zana-ai/zcc-domain').InteractionContract {
  const row = service.get(interactionId);
  if (!row || row.pluginId !== pluginId) throw new Error(`no interaction: ${interactionId}`);
  return row;
}

function toPluginThreadSummary(row: {
  id: string;
  title?: string | null;
  updatedAt?: number;
  projectId: string;
  hostId: string;
  environmentId: string | null;
  providerId: string;
  status: string;
  originKind?: string | null;
  originPluginId?: string | null;
  visibility?: string;
  archivedAt?: number | null;
  pinnedAt?: number | null;
  createdAt?: number;
  parentThreadId?: string | null;
}): PluginSdkThreadSummary {
  return {
    id: row.id,
    title: row.title ?? null,
    titleFallback: null,
    updatedAt: row.updatedAt ?? row.createdAt ?? 0,
    deletedAt: null,
    projectId: row.projectId,
    hostId: row.hostId,
    environmentId: row.environmentId,
    providerId: row.providerId,
    status: row.status,
    originKind: row.originKind,
    originPluginId: row.originPluginId,
    visibility: row.visibility,
    archivedAt: row.archivedAt,
    pinnedAt: row.pinnedAt,
    createdAt: row.createdAt,
    parentThreadId: row.parentThreadId
  };
}

/** The project's effective AI harness, resolved like `GET /api/v1/harness/effective-default`. */
export function productProjectHarnessDefault(
  ctx: Pick<ProductHttpContext, 'toProjects' | 'hostHub' | 'config' | 'dataDir' | 'db'>,
  projectId: string,
  hostId?: string
) {
  const project = ctx.toProjects().find((row) => row.id === projectId);
  if (!project) return Promise.resolve({ ok: false as const, code: 'NOT_FOUND' as const, message: 'Project not found' });
  return harnessEffectiveDefault({
    hub: ctx.hostHub,
    project,
    config: ctx.config.getConfig(),
    personas: listJsonFiles(join(ctx.dataDir, 'personas')) as Persona[],
    hostId: resolveProjectHost(ctx, hostId ?? project?.hostId)
  });
}

/** `sdk.providers.list`: `available` reflects bridge state plus host install/enable when probeable. */
export async function productListProviders(
  ctx: Pick<ProductHttpContext, 'db' | 'hostHub' | 'requireProviderProbe'>,
  environmentId?: string
) {
  const environment = environmentId ? getEnvironment(ctx.db, environmentId) : null;
  const providers = listThreadProviders();
  const probe = providers.some(p => p.placement !== 'server') && ctx.hostHub.connectedHostIds?.().length !== 0
    ? await harnessVerifyBundle(ctx.hostHub, environment?.hostId ?? undefined).catch(() => null)
    : null;
  return providers.map((provider) => ({
    id: provider.id,
    displayName: provider.displayName,
    ...(provider.placement === 'server' && { placement: 'server' as const }),
    available: (provider.placement === 'server' || !ctx.requireProviderProbe || !!probe) && pluginProviderAvailable(provider, probe),
    capabilities: {
      permissionModes: [...(provider.capabilities.permissionModes ?? [])],
      supportsServiceTier: provider.capabilities.supportsServiceTier
    }
  }));
}

export function createAttachedProductPluginService(
  ctx: ProductHttpContext,
  opts?: Pick<
    PluginServiceOptions,
    'onAgentCapabilitiesChanged' | 'onAppsChanged' | 'watchBuiltinPluginSources' | 'hostAgentToolSource'
  >
    & { bundledRoot?: string }
): PluginService {
  const interactions = new InteractionService(ctx.db);
  const plugins = createPluginService({
    dataDir: ctx.dataDir,
    bundledRoot: opts?.bundledRoot ?? defaultBundledRoot(),
    onSandboxUnavailable: (reason) => { void pushSandboxUnavailableNotice(ctx, reason); },
    pluginHostArtifacts: ctx.pluginHostArtifacts,
    ...(opts?.hostAgentToolSource ? { hostAgentToolSource: opts.hostAgentToolSource } : {}),
    requestPluginInteraction: (args) => getConversationThread(ctx.db, args.threadId) || !ctx.ptyInteractions.hasSession(args.threadId)
      ? ctx.pendingInteractions.requestPluginInteraction(args)
      : ctx.ptyInteractions.request({ ...args, sessionId: args.threadId }),
    interruptPluginInteractions: (pluginId) => {
      ctx.pendingInteractions.interruptPluginInteractions(pluginId);
      ctx.ptyInteractions.interruptForPlugin(pluginId);
    },
    consumePluginApproval: ({ pluginId, token, binding }) => ctx.verifyPluginApproval?.(token, pluginId, binding) ?? false,
    getInteraction: async ({ pluginId, interactionId }) => {
      const row = interactions.get(interactionId);
      return row && row.pluginId === pluginId ? row : null;
    },
    upsertInteraction: async ({ pluginId, projectId, correlationId, kind, payload }) =>
      interactions.upsertInteraction({ pluginId, projectId, correlationId, kind, payload }),
    acknowledgeInteraction: async ({ pluginId, interactionId, generation }) => {
      ownedInteractionOrThrow(interactions, pluginId, interactionId);
      return interactions.acknowledge({ interactionId, generation });
    },
    cancelInteraction: async ({ pluginId, interactionId, generation }) => {
      ownedInteractionOrThrow(interactions, pluginId, interactionId);
      return interactions.resolve(interactionId, generation, 'cancelled');
    },
    onAgentCapabilitiesChanged: opts?.onAgentCapabilitiesChanged,
    onAppsChanged: apps => {
      ctx.hub.emit('plugin-apps:changed', null);
      return opts?.onAppsChanged?.(apps);
    },
    getAppConfig: () => ctx.config.getConfig(),
    watchBuiltinPluginSources:
      opts?.watchBuiltinPluginSources ?? process.env.ZCC_MANAGED_DEV_BUILTIN_PLUGIN_HOT_RELOAD === '1',
    pushInbox: (args) => productPushInbox(ctx, args),
    listProjects: async () => productListProjects(ctx),
    registerPersonas: (pluginId, personas) => productRegisterPersonas(ctx, pluginId, personas),
    registerTeams: (pluginId, teams) => productRegisterTeams(ctx, pluginId, teams),
    productContext: ctx,
    getThread: async ({ threadId }) => {
      const row = getConversationThread(ctx.db, threadId);
      if (!row) return null;
      return toPluginThreadSummary(row);
    },
    listThreadEvents: async ({ threadId, limit, beforeSeq, types, order }) => {
      const cap = Math.min(500, Math.max(1, Math.floor(limit ?? 500)));
      const rows = listConversationThreadEventsWindow(ctx.db, threadId, { limit: cap, beforeSeq, ...(types?.length && { type: types }) });
      const mapped = rows.map((row) => ({
        seq: row.sequence,
        createdAt: row.createdAt,
        type: row.type,
        payload: row.payload
      }));
      return order === 'desc' ? mapped.slice().reverse() : mapped;
    },
    postThreadMessage: async ({ pluginId, threadId, text, requestId }) => {
      const thread = getConversationThread(ctx.db, threadId);
      if (!thread || thread.originPluginId !== pluginId || (!requestId && thread.archivedAt != null)) {
        throw new Error('Posting requires an active conversation owned by the plugin');
      }
      const type = 'system/plugin/message';
      const payload = { type, scope: { kind: 'thread' }, threadId, pluginId, text,
        ...(requestId && { deliveryHash: createHash('sha256').update(requestId).digest('hex') }) };
      const event = requestId
        ? appendPluginMessageOnce(ctx.db, payload, requestId, thread.archivedAt != null)
        : appendConversationThreadEvent(ctx.db, { threadId, type, payload });
      if (event) ctx.hub.emit('threads:event', { threadId, sequence: event.sequence, kind: 'thread.event', type, payload });
    },
    sendThread: async ({ threadId, prompt, visibility, mode, messageSource, agentContext }) => {
      const existing = getConversationThread(ctx.db, threadId);
      const useInitialPlan = existing?.originPluginId && !existing.providerThreadId
        && getThreadExecutionState(ctx.db, threadId)?.requestedMode === 'plan'
        && !readLastThreadExecution(ctx, threadId).acpMode;
      const input = useInitialPlan
        ? [{ ...slashPlanPromptInput(prompt).input, ...(visibility ? { visibility } : {}) }]
        : attributedPromptInput(prompt, { agentContext }, visibility);
      const thread = await sendConversationTurn(
        ctx,
        threadId,
        input,
        mode ?? 'start',
        undefined,
        { origin: 'system', ...(messageSource ? { messageSource } : {}) }
      );
      return { id: thread.id };
    },
    stopThread: async ({ threadId }) => {
      await stopConversation(ctx, threadId);
      return { ok: true as const };
    },
    threadOutput: async ({ threadId }) => conversationThreadOutput(ctx, threadId),
    defaultExecutionOptions: async ({ threadId }) => {
      const thread = getConversationThread(ctx.db, threadId);
      if (!thread) throw new Error('unknown-thread');
      const last = readLastThreadExecution(ctx, threadId);
      const environment = thread.environmentId ? getEnvironment(ctx.db, thread.environmentId) : null;
      const provider = getThreadProvider(thread.providerId);
      const discovered = provider?.placement === 'server'
        ? await serverThreads(ctx).models(thread.providerId)
        : await ctx.modelCatalogs.read({
          hostId: thread.hostId,
          providerId: thread.providerId,
          scope: provider?.models?.scope ?? 'workspace',
          refresh: provider?.models?.refresh,
          bridgeLaunch: bridgeLaunchForProvider(thread.providerId, ctx.pluginHostArtifacts),
          ...(environment?.path ? { cwd: environment.path } : {}),
          ...(last.model ? { requiredModel: last.model } : {})
        });
      const catalog = provider?.placement === 'server' ? discovered : overlayCustomModels(discovered, ctx.config.getConfig(), provider);
      return resolvePluginDefaultExecutionOptions({
        providerId: thread.providerId,
        lastModel: last.model,
        lastReasoningLevel: last.reasoningLevel,
        catalog
      });
    },
    getEnvironment: async ({ environmentId }) => {
      const environment = getEnvironment(ctx.db, environmentId);
      if (!environment) throw new Error('unknown-environment');
      return {
        id: environment.id,
        projectId: environment.projectId,
        hostId: environment.hostId,
        path: environment.path
      };
    },
    readWorkspaceFile: async ({ hostId, path, rootPath }) => {
      if (!path.trim()) throw new Error('path is required');
      const result = await readHostFile(ctx, {
        hostId,
        path,
        ...(rootPath?.trim() ? { rootPath } : {})
      });
      return {
        content: result.content,
        contentEncoding: result.contentEncoding,
        sizeBytes: result.sizeBytes
      };
    },
    listProviders: async ({ environmentId }) => productListProviders(ctx, environmentId),
    loadProviderModels: async ({ providerId, hostId, environmentId }) => {
      const environment = environmentId ? getEnvironment(ctx.db, environmentId) : null;
      if (environmentId && !environment) throw new Error('unknown-environment');
      if (environment && hostId && environment.hostId !== hostId) throw new Error('environment does not belong to host');
      const provider = getThreadProvider(providerId);
      if (provider?.placement === 'server') return serverThreads(ctx).models(providerId);
      const result = await ctx.modelCatalogs.read({
        hostId: ctx.hostHub.resolveHostId(environment?.hostId ?? hostId),
        providerId,
        scope: provider?.models?.scope ?? 'workspace',
        refresh: provider?.models?.refresh,
        bridgeLaunch: bridgeLaunchForProvider(providerId, ctx.pluginHostArtifacts),
        ...(environment?.path ? { cwd: environment.path } : {})
      });
      return { ...result, ...overlayCustomModels(result, ctx.config.getConfig(), provider) };
    },
    archiveThread: async ({ threadId }) => {
      const ok = await archiveConversation(ctx, threadId);
      if (!ok) throw new Error('unknown-thread');
      return { id: threadId };
    },
    forkThread: async ({ threadId, sourceSeqEnd, visibility, agentContextSeed, title, pluginId }) => {
      const thread = await forkConversation(ctx, threadId, {
        sourceSeqEnd,
        visibility,
        originPluginId: pluginId,
        agentContextSeed,
        title,
        origin: 'system'
      });
      return { id: thread.id };
    },
    listThreads: async ({ includeHidden, originKind, originPluginId, archived, limit, offset, order, before }) => {
      return queryConversationThreads(ctx.db, {
        includeHidden, originKind, originPluginId, archived, limit, offset, order, before
      }).map(toPluginThreadSummary);
    },
    listQueuedMessages: async ({ threadId }) => {
      return (await listQueuedMessages(ctx.dataDir, threadId)).map((row) => ({ id: row.id }));
    },
    createQueuedMessage: async ({ threadId, input, senderThreadId }) => {
      const thread = getConversationThread(ctx.db, threadId);
      if (!thread) throw new Error('Thread is not registered');
      const normalized = await normalizePortableAttachments(ctx, input, thread.projectId, thread.hostId);
      const message = await createQueuedMessage(ctx.dataDir, threadId, normalized as never, {
        senderThreadId
      });
      return { id: message.id };
    },
    spawnThread: async ({
      pluginId,
      projectId,
      prompt,
      deferFirstTurn,
      providerId,
      harness,
      parentThreadId,
      title,
      model,
      reasoningLevel,
      permissionMode,
      visibility,
      environment,
      hostId,
      serviceTier,
      pluginMetadata,
      record,
      messageSource,
      agentContext
    }) => {
      const project = ctx.toProjects().find((row) => row.id === projectId);
      const serverPlaced = providerId && getThreadProvider(providerId)?.placement === 'server';
      // Check the pin before a harness probe. An SSH Project can only use its
      // bound daemon, including when a plugin explicitly selected a provider.
      if (!serverPlaced && project?.remote && !project.hostId) {
        throw new ThreadCreateError(409, REMOTE_HOST_DAEMON_REQUIRED, REMOTE_HOST_DAEMON_REQUIRED_MESSAGE);
      }
      // The Default Project alone can provision a personal directory on a
      // secondary machine. Reusing a checkout never grants that fallback.
      const allowPersonal = project?.quickAgent && !project.remote && environment?.kind !== 'reuse';
      if (!serverPlaced && hostId !== undefined && !allowPersonal && (!project || !projectMachineIds(project, getPrimaryHost(ctx.db)?.id).includes(hostId))) {
        throw new ThreadCreateError(403, 'host-workspace-mismatch', 'This Project has no registered checkout on the requested machine.');
      }
      if (serverPlaced) hostId = undefined;
      else if (project?.remote) hostId = project.hostId;
      if (harness === 'project-default') {
        hostId = resolveProjectHost(ctx, hostId ?? project?.hostId);
      }
      const resolved = await resolvePluginSpawnProvider({
        providerId,
        harness,
        providers: listThreadProviders(),
        defaultHarness: ctx.config.getConfig().defaultHarness,
        defaultThreadProviderId: resolveThreadProviderDefault(
          project?.defaultThreadProviderId,
          ctx.config.getConfig().defaultThreadProviderId
        ).providerId,
        effectiveDefault: () => pluginEffectiveHarnessDefault(
          ctx,
          { pluginId, projectId, ...(hostId ? { hostId } : {}) },
          () => productProjectHarnessDefault(ctx, projectId, hostId)
        )
      });
      const routing = await productPluginSpawnRouting(ctx, {
        projectId,
        pluginId,
        ...(hostId ? { hostId } : {}),
        providerId: resolved.providerId,
        ...(resolved.harness ? { harness: resolved.harness } : {})
      });
      // Explicit spawn arguments win over resolved overrides (they are the
      // plugin's per-call choice); resolved overrides win over the yolo hint.
      const effectiveModel = model ?? routing?.model;
      const effectivePermissionMode = permissionMode ?? routing?.permissionMode ?? resolved.permissionMode;
      const planned = prompt && routing?.slashPlan ? slashPlanPromptInput(prompt) : null;
      let thread: Awaited<ReturnType<typeof createConversationFromRequest>>;
      try {
        const firstInput = prompt ? (planned ? [planned.input] : attributedPromptInput(prompt, { agentContext })) : [];
        thread = await createConversationFromRequest(ctx, {
          projectId,
          providerId: resolved.providerId,
          input: prompt ? [planned?.text ?? prompt] : [],
          promptInput: record ? await recordConversationInput(ctx, firstInput, record.binding.page, undefined, record.content) : firstInput,
          ...(record && { recordBinding: record.binding }),
          ...(messageSource ? { messageSource } : {}),
          ...(deferFirstTurn ? { deferFirstTurn: routing?.slashPlan ? 'slash-plan' : true } : {}),
          title: title?.trim() || `Plugin: ${pluginId}`,
          parentThreadId,
          originPluginId: pluginId,
          origin: 'system',
          ...(visibility ? { visibility } : {}),
          ...(!serverPlaced && (project?.remote && environment?.kind === 'reuse'
            ? { expectedRemoteEnvironmentId: environment.environmentId }
            : { environment })),
          ...(hostId ? { hostId } : {}),
          ...(serviceTier ? { serviceTier } : {}),
          ...(effectiveModel ? { model: effectiveModel } : {}),
          ...(reasoningLevel ? { reasoningLevel: reasoningLevel as never } : {}),
          ...(effectivePermissionMode ? { permissionMode: effectivePermissionMode } : {}),
          ...(routing?.acpMode ? { acpMode: routing.acpMode } : {}),
          ...(pluginMetadata ? { pluginMetadata } : {})
        });
      } catch (error) {
        // A model chosen by an AI-harness override (not by the caller) that the
        // thread catalog rejects is a settings problem; say where it came from.
        const fromOverride = !model && routing?.applied.find((entry) => entry.field === 'model');
        if (fromOverride && error instanceof ThreadCreateError && error.code === 'invalid-model') {
          throw new PluginSpawnHarnessError(
            `${error.message} (from the ${fromOverride.source} AI harness override).`,
            fromOverride.source === 'plugin' ? PLUGIN_AI_HARNESS_SETTINGS_HINT : AI_HARNESS_SETTINGS_HINT
          );
        }
        throw error;
      }
      return { id: thread.id };
    },
    unarchiveThread: async ({ threadId }) => {
      const thread = await unarchiveConversation(ctx, threadId);
      return { id: thread.id };
    },
    getPluginMetadata: async ({ threadId, pluginId }) => {
      return readConversationPluginMetadata(ctx.db, threadId, pluginId);
    },
    updatePluginMetadata: async ({ threadId, pluginId, set, remove }) => {
      return updateConversationPluginMetadata(ctx.db, { threadId, pluginId, set, remove });
    }
  });
  ctx.plugins = plugins;
  const stopInteractionMaintenance = startInteractionMaintenance(ctx.db);
  const originalStop = plugins.stop.bind(plugins);
  plugins.stop = () => {
    stopInteractionMaintenance();
    originalStop();
    if (ctx.plugins === plugins) ctx.plugins = undefined;
  };
  return plugins;
}

export async function startAttachedProductPluginService(
  ctx: ProductHttpContext,
  plugins: PluginService
): Promise<void> {
  await plugins.start();
  if (ctx.plugins !== plugins) return;
  await recoverServerPlacedThreads(ctx);
  if (ctx.plugins !== plugins) return;
  const prewarmProviders = selectModelCatalogPrewarmProviders({
    providers: listThreadProviders(),
    config: ctx.config.getConfig(),
    projectDefaults: ctx.projects.list().map((project) => project.defaultThreadProviderId)
  });
  for (const hostId of ctx.hostHub.connectedHostIds()) {
    for (const provider of prewarmProviders) {
      try {
        void ctx.modelCatalogs.read({
          hostId,
          providerId: provider.id,
          scope: 'host',
          refresh: provider.models?.refresh,
          prewarm: true,
          bridgeLaunch: bridgeLaunchForProvider(provider.id, ctx.pluginHostArtifacts)
        }).catch(() => undefined);
      } catch {
        // Host artifacts may still be settling during plugin startup.
      }
    }
  }
}

export async function attachProductPluginService(
  ctx: ProductHttpContext,
  opts?: Pick<
    PluginServiceOptions,
    'onAgentCapabilitiesChanged' | 'onAppsChanged' | 'watchBuiltinPluginSources' | 'hostAgentToolSource'
  >
    & { bundledRoot?: string }
): Promise<PluginService> {
  const plugins = createAttachedProductPluginService(ctx, opts);
  await startAttachedProductPluginService(ctx, plugins);
  return plugins;
}

export function bundledPluginsRootFromDataDir(dataDir: string, override?: string): string {
  return override ?? join(dataDir, '..', 'plugins');
}

/** Branding remains available for disabled and headless plugins. */
export function pluginAssetRootFromService(
  plugins: PluginService | undefined,
  pluginId: string,
  assetPath?: string
): string | null {
  const row = plugins?.get(pluginId);
  if (row?.icon?.startsWith('./') && /\.(svg|png|webp|jpe?g|gif)$/i.test(row.icon) && assetPath === row.icon.slice(2)) return row.rootDir;
  return row?.enabled && row.appEntry && plugins?.appUrl(pluginId) ? row.rootDir : null;
}

export { toPluginAppSnapshot };
