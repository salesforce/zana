import {serverTransfersEnabled} from './server-image-input.js';
import { inlineServerImages } from './server-image-input.js';
import { assertServerInput, dispatchServerTurn, resolveServerExecution } from './server-placed-thread.js';
import { resolveUnmanagedAttach } from './host-unmanaged-path.js';
import { authorizedServiceTier } from './provider-service-tier.js';
import { normalizePortableAttachments } from '../projects/portable-attachments.js';
import { projectOnHost, ProjectSourceUnavailableError } from '@zana-ai/zcc-domain/project';
import type { ThreadStartResult } from '@zana-ai/zcc-contracts/host-rpc';
import {
  appendConversationThreadEvent,
  ensureServerPlacementHost,
  SERVER_PLACEMENT_HOST_ID,
  markRecordDispatchStarted,
  createConversationThread,
  createEnvironment,
  findProjectEnvironmentByHostPath,
  getConversationThread,
  getEnvironment,
  getPrimaryHost,
  getLatestConversationCheckpoint,
  listExecutionHosts,
  updateEnvironmentDiscovery,
  updateEnvironmentStatus,
  updateConversationThreadStatus,
  setConversationProviderThreadId,
  patchThreadPluginMetadata,
  type ConversationThreadRow,
  type ConversationThreadTitleSource,
  type EnvironmentRow
} from '@zana-ai/zcc-db';
import {
  buildManagedBranchName,
  titleFromPrompt,
  type SpawnEnvironmentChoice
} from '@zana-ai/zcc-domain';
import type { Project } from '@zana-ai/zcc-domain/product';
import { MODERN_SQUAD_PRIVATE_NAMESPACE, MODERN_SQUAD_THREAD_ORIGIN } from '@zana-ai/zcc-domain/squad-origin';
import type { ReasoningLevel, PromptInput } from '@zana-ai/zcc-domain/thread-runtime';
import { clampPermissionModeToHost } from '../hosts/permission-ceiling.js';
import type { EnvironmentProvisionResult } from '@zana-ai/zcc-contracts/host-rpc';
import { provisionCommandFor } from './spawn-environment-provision.js';
import { AmbiguousHostError, HostUnavailableError } from '../../http/host-hub.js';
import type { ProductHttpContext } from '../../http/product-context.js';
import { applyLoggedConversationLifecycleEvent, scheduleConversationSteerFlush } from './conversation-lifecycle-outcome.js';
import { emitPluginThreadEvent } from '../../plugins/thread-events.js';
import { managedPathOnHost } from './host-managed-path.js';
import { resolvePersonalTargetPathOnHost } from './host-personal-path.js';
import {
  bridgeLaunchForProvider,
  canonicalThreadProviderId,
  getThreadProvider,
  waitForThreadProvider
} from './thread-provider-catalog.js';
import { ThreadCreateError } from '../../http/thread-create.js';
import { permissionModeForNewThread } from './thread-permission-default.js';
import { validateProviderModelSelection } from './provider-model-validation.js';
import { appendClientTurnRequested } from './client-turn-requested.js';
import { withConversationSend, type ConversationSendLease } from './conversation-send-guard.js';
import { startLiveTurnCommand } from './conversation-live-turn.js';
import {
  boundRemoteHostId,
  isRemoteToolProxyActive,
  remoteWorkspacePath,
  resolveHarnessWorkspacePath,
  REMOTE_HOST_DAEMON_REQUIRED,
  REMOTE_HOST_DAEMON_REQUIRED_MESSAGE,
  threadLaunchRemote
} from './remote-tool-proxy.js';
import { resolveSpawnChoiceForHost } from './spawn-choice-for-host.js';
import { modelCatalogCwd, threadStartCwd } from './thread-start-cwd.js';
import { toRemoteStartPathHost } from '../hosts/host-public.js';
import { packConversationSessionTooling } from './conversation-session-tools.js';
import { attachmentMarkersFromInput, hostPromptInputFromInput, resolvePromptAttachmentPath } from '../projects/attachments.js';
import { attachmentPathResolverForHost } from '../projects/host-attachments.js';
import { withResolvedPluginMentionContext } from '../../plugins/plugin-mentions.js';
import {
  withResolvedPathMentionContext,
  workspacePathMentionReaders
} from '../../plugins/path-mentions.js';
import { conversationThreadView } from './conversation-thread-view.js';
import {
  requestedExecutionModeFromTurn,
  claudeCodePermissionModeForTurn
} from './conversation-execution-mode.js';
import { derivedProviderOptionsForCommand } from './derived-provider-options.js';
import { threadSkillSelection } from './thread-automated-skill-selection.js';
import { recordThreadExecutionMode } from './conversation-plan.js';
import { admissionPromptFromInput } from '../../plugins/admission-prompt.js';
import { admissionRefusal, admitDispatch } from './dispatch-service.js';
import type { DispatchOrigin } from '@zana-ai/zcc-domain';
import { persistConversationPluginMetadataSeed } from './conversation-plugin-metadata.js';
import { realpath } from 'node:fs/promises';

export {
  conversationThreadView,
  conversationThreadViews,
  type ConversationThreadView
} from './conversation-thread-view.js';

export interface CreateConversationInput {
  projectId: string;
  providerId: string;
  input: string[];
  /** Plugin SDK only. Provision the conversation and wait for its first real message. */
  deferFirstTurn?: true | 'slash-plan';
  promptInput?: unknown;
  hostId?: string;
  id?: string;
  environment?: SpawnEnvironmentChoice;
  /** SDK-only assertion on the current SSH checkout. Never populated by the HTTP request parser. */
  expectedRemoteEnvironmentId?: string;
  checkout?: { kind: 'existing'; name: string } | { kind: 'new'; name: string; baseBranch: string };
  cwd?: string;
  title?: string;
  permissionMode?: 'accept-edits' | 'auto' | 'full';
  model?: string;
  reasoningLevel?: ReasoningLevel;
  serviceTier?: string;
  acpMode?: string;
  parentThreadId?: string;
  visibility?: 'visible' | 'hidden';
  originPluginId?: string | null;
  recordBinding?: import('@zana-ai/zcc-db').RecordConversationBinding;
  pluginMetadata?: import('@zana-ai/zcc-domain/thread-runtime').JsonObject;
  automatedSkillIds?: string[];
  /** Who produced the opening prompt; absent means a person. */
  origin?: DispatchOrigin;
  /** Display attribution for a plugin-delivered opening message. */
  messageSource?: import('@zana-ai/zcc-domain/thread-runtime').MessageSource;
}

const THREAD_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireProject(ctx: ProductHttpContext, projectId: string, needsCheckout = true): Project {
  const project = ctx.toProjects().find((row) => row.id === projectId);
  if (!project) {
    throw new ThreadCreateError(404, 'unknown-project', 'project is not registered');
  }
  if (needsCheckout && (!project.path || project.path.length === 0)) {
    throw new ThreadCreateError(403, 'cwd-escape', 'project path is not a confined directory');
  }
  return project;
}

function mapHostError(error: unknown): ThreadCreateError {
  if (error instanceof HostUnavailableError) {
    return new ThreadCreateError(503, 'host-unavailable', error.message);
  }
  if (error instanceof AmbiguousHostError) {
    return new ThreadCreateError(409, 'ambiguous-host', error.message);
  }
  if (error && typeof error === 'object' && 'code' in error) {
    const code = String((error as { code: string }).code);
    const message = error instanceof Error ? error.message : String(error);
    if (code === 'path_not_found') return new ThreadCreateError(400, code, message);
    if (code === 'provider_unavailable') return new ThreadCreateError(503, code, message);
    if (code === 'cwd-escape') return new ThreadCreateError(403, code, message);
    return new ThreadCreateError(502, code, message);
  }
  return new ThreadCreateError(500, 'thread-create-failed', error instanceof Error ? error.message : String(error));
}

export function threadTitle(input: Pick<CreateConversationInput, 'title'>, prompt: string[]): string {
  if (input.title?.trim()) return input.title.trim().slice(0, 120);
  if (prompt[0]) return titleFromPrompt(prompt[0]) || 'Thread';
  return 'Thread';
}

export function threadTitleSource(input: Pick<CreateConversationInput, 'title'>): ConversationThreadTitleSource {
  return input.title?.trim() ? 'user' : 'prompt';
}

export function requestAutoThreadTitle(
  ctx: ProductHttpContext,
  input: CreateConversationInput,
  threadId: string,
  prompt: string[]
): void {
  const namer = ctx.threadTitleNamer;
  if (!namer) return;
  if (input.title?.trim()) {
    namer.reserve(threadId);
    return;
  }
  const text = prompt[0]?.trim();
  if (!text) return;
  namer.request(threadId, text);
}

async function startConversationOnHost(
  ctx: ProductHttpContext,
  args: {
    lease: ConversationSendLease;
    hostId: string;
    project: Project;
    thread: ConversationThreadRow;
    prompt: string[];
    hostPrompt: PromptInput[];
    environmentId: string;
    input: CreateConversationInput;
    remoteToolProxy: boolean;
    dropCwd?: boolean;
    beforeStart?: () => void;
  }
): Promise<{ permissionMode: string }> {
  const providerId = canonicalThreadProviderId(args.input.providerId);
  const provider = getThreadProvider(providerId);
  if (!provider) {
    throw new ThreadCreateError(400, 'invalid-provider', `unknown thread provider: ${args.input.providerId}`);
  }
  const environment = getEnvironment(ctx.db, args.environmentId);
  const launchCwd = threadStartCwd(environment, args.input.cwd);
  const validationCwd = modelCatalogCwd(environment, launchCwd, args.dropCwd || (args.project.remote && !args.remoteToolProxy));
  await validateProviderModelSelection(ctx, {
    hostId: args.hostId,
    providerId,
    ...(validationCwd ? { cwd: validationCwd } : {}),
    ...(args.input.model ? { model: args.input.model } : {}),
    ...(args.input.reasoningLevel ? { reasoningLevel: args.input.reasoningLevel } : {})
  });
  const sessionTooling = await packConversationSessionTooling(ctx, {
    threadId: args.thread.id,
    automatedSkillIds: args.input.automatedSkillIds,
    projectId: args.project.id
  });
  args.lease.assertCurrent();
  const requestedMode = requestedExecutionModeFromTurn({
    acpMode: args.input.acpMode,
    input: args.hostPrompt
  });
  const claudeCodePermissionMode = claudeCodePermissionModeForTurn(providerId, requestedMode);
  recordThreadExecutionMode(ctx.db, {
    threadId: args.thread.id,
    requestedMode,
    effectiveMode: requestedMode
  });
  const requestedPermissionMode = permissionModeForNewThread(args.input.providerId, args.input.permissionMode, ctx.config.getConfig().defaultThreadPermissionMode);
  const permissionMode = clampPermissionModeToHost(ctx.db, args.hostId, requestedPermissionMode) ?? requestedPermissionMode;
  const providerOptions = await derivedProviderOptionsForCommand({
    providerId,
    threadId: args.thread.id,
    projectId: args.project.id,
    model: args.input.model,
    permissionMode,
    promptMode: requestedMode === 'plan' ? 'plan' : undefined,
    plugins: ctx.plugins,
  skillSelection: threadSkillSelection(ctx.db, args.thread.id)
  });
  args.lease.assertCurrent();
  args.beforeStart?.();
  const clientRequestId = appendClientTurnRequested(ctx, {
    threadId: args.thread.id,
    prompt: args.prompt,
    promptInput: args.input.promptInput,
    kind: 'thread-start',
    permissionMode,
    model: args.input.model,
    reasoningLevel: args.input.reasoningLevel,
    serviceTier: args.input.serviceTier,
    acpMode: args.input.acpMode,
    ...(args.input.messageSource ? { messageSource: args.input.messageSource } : {})
  });
  const checkpoint = getThreadProvider(providerId)?.capabilities.fork === 'checkpoint'
    ? getLatestConversationCheckpoint(ctx.db, args.thread.id)?.checkpoint
    : undefined;
  const release = args.lease.retain();
  try {
    // After dispatch can reach the host, retries must reopen this thread even if its acknowledgement is lost.
    if (args.input.recordBinding) markRecordDispatchStarted(ctx.db, args.thread.id);
    startLiveTurnCommand(ctx, {
      hostId: args.hostId,
      command: {
        type: 'thread.start',
        threadId: args.thread.id,
        environmentId: args.environmentId,
        projectId: args.project.id,
        providerId,
        input: args.hostPrompt,
        cwd: args.dropCwd
          ? undefined
          : (args.remoteToolProxy || !args.project.remote ? launchCwd : undefined),
        title: args.thread.title ?? undefined,
        bridgeLaunch: bridgeLaunchForProvider(providerId, ctx.pluginHostArtifacts),
        permissionMode,
        ...(args.input.model ? { model: args.input.model } : {}),
        ...(args.input.reasoningLevel ? { reasoningLevel: args.input.reasoningLevel } : {}),
        ...(args.input.serviceTier ? { serviceTier: args.input.serviceTier } : {}),
        ...(args.input.acpMode ? { acpMode: args.input.acpMode } : {}),
        ...(claudeCodePermissionMode ? { claudeCodePermissionMode } : {}),
        ...(providerOptions ? { providerOptions } : {}),
        ...(clientRequestId ? { clientRequestId } : {}),
        ...(checkpoint ? { providerCheckpointId: checkpoint } : {}),
        ...(args.input.automatedSkillIds !== undefined ? { automatedSkillIds: args.input.automatedSkillIds } : {}),
        ...sessionTooling,
        ...(args.remoteToolProxy ? {
          remote: threadLaunchRemote(
            args.project,
            remoteWorkspacePath(
              args.project,
              args.remoteToolProxy,
              ctx.config.getConfig().remoteDefaultPath,
              listExecutionHosts(ctx.db).map(toRemoteStartPathHost)
            )
          ),
          remoteToolProxy: true
        } : {})
      },
      onSuccess: (result) => {
        try {
          const started = result as ThreadStartResult;
          if (!args.lease.cancelled && started?.providerThreadId) {
            setConversationProviderThreadId(ctx.db, args.thread.id, started.providerThreadId);
            // Squad members only: durable start-time restore support, read later by main's native-recovery capture.
            if (args.thread.originPluginId === MODERN_SQUAD_THREAD_ORIGIN && started.sessionRestorable !== undefined) {
              patchThreadPluginMetadata(ctx.db, {
                threadId: args.thread.id, pluginId: MODERN_SQUAD_PRIVATE_NAMESPACE,
                set: { squadSessionRestorable: started.sessionRestorable }, remove: []
              });
            }
            // Steers sent while the session was starting can land now.
            scheduleConversationSteerFlush(ctx, args.thread.id);
          }
        } finally { release(); }
      },
      onError: (error) => {
        void import('./conversation-turn-settlement.js')
          .then(({ settleLiveTurnCommandFailure }) => {
            settleLiveTurnCommandFailure(ctx, {
              thread: args.thread,
              commandType: 'thread.start',
              clientRequestId,
              error: args.lease.cancelled
                ? new ThreadCreateError(409, 'send_cancelled', 'Send cancelled by Stop or Archive')
                : error
            });
          })
          .catch(() => undefined)
          .finally(release);
      }
    });
  } catch (error) {
    release();
    throw error;
  }
  // permissionMode is the closest server-computed signal for "plan vs an actual
  // agent run" (PORTABLE_EXECUTION_STATES in AgentLauncher.tsx) available at this
  // seam — surfaced to plugins as PluginThreadEvent.executionState.
  return { permissionMode };
}

const RESERVED_SQUAD_ORIGINS = new Set([MODERN_SQUAD_THREAD_ORIGIN, MODERN_SQUAD_PRIVATE_NAMESPACE]);
function isReservedOriginPluginId(id: string | null | undefined): boolean {
  return typeof id === 'string' && (id.startsWith('.') || RESERVED_SQUAD_ORIGINS.has(id));
}

/** Recheck after the asynchronous model probe in case the environment changed. */
function assertRemoteCheckout(expectedId: string | undefined, path: string, row: EnvironmentRow | null): void {
  if (expectedId !== undefined && (row?.id !== expectedId || row.status !== 'ready' || row.managed ||
    row.workspaceProvisionType !== 'unmanaged' || row.path !== path)) {
    throw new ThreadCreateError(403, 'host-workspace-mismatch', 'The original Project checkout is unavailable.');
  }
}

/** Pre-insert validation. The environment may not exist yet, so the catalogue cwd is
 * derived from the reused environment or, for a new one, the source checkout. */
async function assertProviderModelBeforeCreate(
  ctx: ProductHttpContext,
  args: {
    projectId: string;
    hostId: string;
    providerId: string;
    input: CreateConversationInput;
    workspacePath: string;
    choice: SpawnEnvironmentChoice;
    hostOwnsCwd: boolean;
  }
): Promise<void> {
  if (!getThreadProvider(args.providerId)) {
    throw new ThreadCreateError(400, 'invalid-provider', `unknown thread provider: ${args.providerId}`);
  }
  let environment: Pick<EnvironmentRow, 'path' | 'workspaceProvisionType'>;
  if (args.choice.kind === 'reuse') {
    const reused = getEnvironment(ctx.db, args.choice.environmentId);
    // A missing or foreign environment is refused with its own error below; do not read
    // its catalogue or let a bad model change that error.
    if (!reused || reused.projectId !== args.projectId || reused.hostId !== args.hostId) return;
    environment = reused;
  } else {
    // Mirrors what provisioning stores: an unmanaged attach resolves to workspacePath.
    environment = {
      path: args.workspacePath,
      workspaceProvisionType: args.choice.kind === 'unmanaged' ? 'unmanaged' : 'managed-worktree'
    };
  }
  const cwd = modelCatalogCwd(environment, threadStartCwd(environment, args.input.cwd), args.hostOwnsCwd);
  await validateProviderModelSelection(ctx, {
    hostId: args.hostId,
    providerId: args.providerId,
    ...(cwd ? { cwd } : {}),
    ...(args.input.model ? { model: args.input.model } : {}),
    ...(args.input.reasoningLevel ? { reasoningLevel: args.input.reasoningLevel } : {})
  });
}

export async function createConversationFromRequest(
  ctx: ProductHttpContext,
  input: CreateConversationInput,
  authorizedContext?: { source: 'main-authorized'; projectId: string; hostId?: string; environmentPath?: string; onCreated?: (thread: ConversationThreadRow) => void; prepareOnly?: boolean }
): Promise<ConversationThreadRow> {
  // This separate argument is never populated from a renderer request body.
  if (authorizedContext && (authorizedContext.source !== 'main-authorized' || authorizedContext.projectId !== input.projectId)) {
    throw new ThreadCreateError(403, 'invalid-authorized-context', 'authorized project mismatch');
  }
  // Both squad namespaces (public origin and the private dot-prefixed metadata
  // namespace) and any dot-prefixed id are host-reserved. Do not rely solely on
  // pluginIdSchema rejecting a leading '.'.
  if (!authorizedContext && isReservedOriginPluginId(input.originPluginId)) {
    throw new ThreadCreateError(403, 'invalid-authorized-context', 'squad bindings require main authorization');
  }
  if (!input.projectId) {
    throw new ThreadCreateError(400, 'invalid-project', 'projectId is required');
  }
  if (!input.providerId) {
    throw new ThreadCreateError(400, 'invalid-provider', 'providerId is required');
  }
  await waitForThreadProvider(input.providerId);
  // Resolve once before provisioning or saving a thread. A settings change
  // during launch must not change the policy of an already admitted request.
  input = { ...input, permissionMode: permissionModeForNewThread(input.providerId, input.permissionMode, ctx.config.getConfig().defaultThreadPermissionMode) };
  input.serviceTier = authorizedServiceTier(ctx, input.providerId, input.serviceTier);
  const placementProvider = getThreadProvider(canonicalThreadProviderId(input.providerId));
  const serverPlaced = placementProvider?.placement === 'server';
  const pluginResolvedPromptInput = await withResolvedPluginMentionContext(ctx.plugins, input.promptInput);
  const textPrompt = flattenThreadInput(pluginResolvedPromptInput).map((part) => part.trim()).filter((part) => part.length > 0);
  // Name from what people see, not an agent-only sender header.
  const titlePrompt = flattenThreadInput(
    Array.isArray(pluginResolvedPromptInput)
      ? pluginResolvedPromptInput.filter((part) => !(part && typeof part === 'object' && (part as { visibility?: unknown }).visibility === 'agent-only'))
      : pluginResolvedPromptInput
  ).map((part) => part.trim()).filter((part) => part.length > 0);
  const promptSource = textPrompt.length > 0 ? textPrompt : input.input.map((part) => part.trim()).filter((part) => part.length > 0);
  let resolvedPromptInput = pluginResolvedPromptInput;
  let prompt = hostPromptInputFromInput(
    resolvedPromptInput,
    promptSource,
    serverPlaced ? undefined : (path) => resolvePromptAttachmentPath(ctx.dataDir, input.projectId, path)
  );
  if (prompt.length === 0 && !input.deferFirstTurn) {
    throw new ThreadCreateError(400, 'invalid-input', 'input is required');
  }

  let project = requireProject(ctx, input.projectId, !serverPlaced);
  // Main-authorized creates are squad member starts, admitted by their own entry.
  // A create cannot be held for later, so a wait is a refusal and nothing is created.
  if (!authorizedContext && !input.deferFirstTurn) {
    const refusal = admissionRefusal(await admitDispatch(ctx, {
      projectId: project.id,
      surface: 'modern',
      entry: 'initial',
      origin: input.origin ?? 'user',
      prompt: { text: promptSource.join('\n'), attachmentCount: admissionPromptFromInput(pluginResolvedPromptInput).attachmentCount }
    }));
    if (refusal) throw new ThreadCreateError(409, refusal.code, refusal.message);
  }
  if (serverPlaced) {
    if (authorizedContext || input.automatedSkillIds || input.expectedRemoteEnvironmentId || input.checkout ||
        (input.environment && input.environment.kind !== 'unmanaged')) {
      throw new ThreadCreateError(400, 'unsupported', 'This provider runs on the server without a checkout or automated session.');
    }
    if (placementProvider.unavailableReason) throw new ThreadCreateError(409, 'provider_unavailable', 'Server provider is unavailable');
    assertServerInput(prompt,serverTransfersEnabled(ctx,placementProvider.id));
    const providerId = placementProvider.id;
    const hostId = SERVER_PLACEMENT_HOST_ID;
    const {supportsImages, ...selected} = await resolveServerExecution(ctx, providerId, input);
    const runtimeInput = await inlineServerImages(ctx, project.id, providerId, prompt, supportsImages);
    input = { ...input, ...selected };
    const execution = {model: input.model, reasoningLevel: input.reasoningLevel, permissionMode: input.permissionMode};
    const thread = ctx.db.transaction(() => {
      ensureServerPlacementHost(ctx.db);
      const created = createConversationThread(ctx.db, {
        id: input.id && THREAD_ID_RE.test(input.id) ? input.id : undefined,
        projectId: project.id, hostId, environmentId: null, providerId,
        title: threadTitle(input, Array.isArray(pluginResolvedPromptInput) ? titlePrompt : promptSource),
        titleSource: threadTitleSource(input), status: input.deferFirstTurn ? 'idle' : 'starting',
        parentThreadId: input.parentThreadId ?? null, visibility: input.visibility, originPluginId: input.originPluginId ?? null
      });
      persistConversationPluginMetadataSeed(ctx.db, created.id, input);
      if (input.deferFirstTurn) {
        appendConversationThreadEvent(ctx.db, {
          threadId: created.id, type: 'thread/prepared', payload: {type: 'thread/prepared', execution}
        });
      }
      return created;
    });
    const event = {threadId: thread.id, projectId: thread.projectId, providerId,
      ...(input.model ? {model: input.model} : {}),
      ...(input.reasoningLevel ? {reasoningLevel: input.reasoningLevel} : {}), hadAttachments: prompt.some(part => part.type === 'localImage')};
    emitPluginThreadEvent(ctx, {name: 'thread.created', ...event});
    if (input.deferFirstTurn) {
      ctx.hub.emit('threads:updated', conversationThreadView(ctx, thread));
      return thread;
    }
    return withConversationSend(ctx.db, thread.id, async lease => {
      const clientRequestId = appendClientTurnRequested(ctx, {
        threadId: thread.id, kind: 'thread-start', prompt: promptSource, promptInput: prompt, ...execution,
        ...(input.messageSource ? {messageSource: input.messageSource} : {})
      });
      if (!clientRequestId) {
        failConversationStart(ctx, thread);
        throw new ThreadCreateError(400, 'invalid-input', 'Could not record server conversation input');
      }
      if (input.recordBinding) markRecordDispatchStarted(ctx.db, thread.id);
      applyLoggedConversationLifecycleEvent(ctx, {threadId: thread.id, event: {type: 'run.started'}});
      await dispatchServerTurn(ctx, {thread, lease, input: runtimeInput, clientRequestId, execution, initiator: input.origin ?? 'user'});
      const current = getConversationThread(ctx.db, thread.id) ?? thread;
      requestAutoThreadTitle(ctx, input, current.id, titlePrompt);
      if (current.status === 'active') emitPluginThreadEvent(ctx, {name: 'thread.active', ...event, executionState: input.permissionMode});
      return current;
    });
  }
  const boundRemote = boundRemoteHostId(project);
  if (boundRemote === null) {
    throw new ThreadCreateError(409, REMOTE_HOST_DAEMON_REQUIRED, REMOTE_HOST_DAEMON_REQUIRED_MESSAGE);
  }
  // The Project may have been rebound while resolving the plugin's harness.
  if (input.origin === 'system' && input.hostId && boundRemote && input.hostId !== boundRemote) {
    throw new ThreadCreateError(403, 'host-workspace-mismatch', 'This Project is bound to another machine.');
  }
  const remoteToolProxy = isRemoteToolProxyActive(project, boundRemote ?? input.hostId);
  const primary = getPrimaryHost(ctx.db);
  let hostId: string;
  let workspacePath: string;
  try {
    if (boundRemote) {
      hostId = ctx.hostHub.resolveHostId(boundRemote);
    } else if (remoteToolProxy) {
      if (!primary) {
        throw new ThreadCreateError(503, 'host-unavailable', 'This machine’s host daemon is not connected.');
      }
      hostId = ctx.hostHub.resolveHostId(primary.id);
    } else {
      hostId = ctx.hostHub.resolveHostId(input.hostId ?? project.hostId ?? primary?.id);
    }
    ctx.hostHub.ensureHostSessionReady(hostId);
    if (authorizedContext?.hostId && authorizedContext.hostId !== hostId) {
      throw new ThreadCreateError(403, 'host-workspace-mismatch', 'authorized host mismatch');
    }
    project = projectOnHost(project, hostId, primary?.id);
    workspacePath = await resolveHarnessWorkspacePath({
      project,
      remoteToolProxy,
      remoteDefaultPath: ctx.config.getConfig().remoteDefaultPath,
      hosts: listExecutionHosts(ctx.db).map(toRemoteStartPathHost),
      probeHostHome: async () => {
        const listing = await ctx.hostHub.callHostOnlineRpc<{ directory: string }>({
          hostId,
          command: { type: 'host.browse_directory' }
        });
        return listing.directory;
      }
    });
  } catch (error) {
    if (error instanceof ProjectSourceUnavailableError) throw new ThreadCreateError(400, 'host-workspace-mismatch', error.message);
    if (error instanceof ThreadCreateError) throw error;
    throw mapHostError(error);
  }

  if (authorizedContext?.environmentPath) {
    if (project.remote || remoteToolProxy || (primary && hostId !== primary.id) || input.environment || input.checkout) {
      throw new ThreadCreateError(403, 'host-workspace-mismatch', 'authorized worktree requires the local project host');
    }
    // Main confined this path. Attach it as the environment, not merely a cwd
    // override: the host validates thread.start cwd against its environment.
    workspacePath = await realpath(authorizedContext.environmentPath);
    input = { ...input, cwd: workspacePath };
  }

  resolvedPromptInput = await normalizePortableAttachments(ctx, resolvedPromptInput, input.projectId, hostId);
  input.promptInput = resolvedPromptInput;
  resolvedPromptInput = await withResolvedPathMentionContext(
    resolvedPromptInput,
    workspacePathMentionReaders(ctx, hostId, workspacePath)
  );
  prompt = hostPromptInputFromInput(
    resolvedPromptInput,
    promptSource,
    await attachmentPathResolverForHost(ctx, { hostId, projectId: input.projectId, input: resolvedPromptInput })
  );

  // Presence-only signal for plugins (never the marker text/paths themselves).
  const hadAttachments = attachmentMarkersFromInput(
    resolvedPromptInput,
    (path) => resolvePromptAttachmentPath(ctx.dataDir, input.projectId, path)
  ).length > 0;

  let choice: SpawnEnvironmentChoice = input.environment ?? { kind: 'unmanaged' };
  let expectedRemoteId = input.expectedRemoteEnvironmentId;
  if (expectedRemoteId !== undefined && (!project.remote || input.hostId !== hostId || choice.kind !== 'unmanaged')) {
    throw new ThreadCreateError(403, 'host-workspace-mismatch', 'The original SSH checkout is unavailable.');
  }
  if (project.remote && choice.kind !== 'unmanaged') {
    throw new ThreadCreateError(403, 'remote-unsupported', 'remote projects can only use this checkout');
  }
  // A secondary source can be removed and replaced on the same machine.
  // Validate a plugin's unmanaged reuse against the registered path again.
  // A managed worktree has its own authorized location and must keep it.
  if (input.origin === 'system' && input.originPluginId && choice.kind === 'reuse' && hostId !== primary?.id) {
    const prior = getEnvironment(ctx.db, choice.environmentId);
    if (prior?.workspaceProvisionType === 'unmanaged') {
      expectedRemoteId = choice.environmentId;
      choice = { kind: 'unmanaged' };
    }
  }
  const spawnChoice = resolveSpawnChoiceForHost({
    project,
    choice,
    executionHostId: hostId,
    primaryHostId: primary?.id,
    remoteToolProxy
  });
  if (!spawnChoice.ok) {
    throw new ThreadCreateError(400, spawnChoice.code, spawnChoice.message);
  }
  choice = spawnChoice.choice;
  if (expectedRemoteId !== undefined && choice.kind !== 'unmanaged') {
    throw new ThreadCreateError(403, 'host-workspace-mismatch', 'This machine no longer has the original Project checkout.');
  }
  const dropCwd = spawnChoice.dropCwd;

  const requestedWorkspacePath = workspacePath;
  if (choice.kind === 'unmanaged' || input.checkout) {
    const { path, refusal } = await resolveUnmanagedAttach(ctx, {
      hostId, primaryHostId: primary?.id, projectId: project.id, requestedPath: requestedWorkspacePath,
      checksOutBranch: Boolean(input.checkout)
    }).catch(error => { throw mapHostError(error); });
    workspacePath = path;
    if (refusal) {
      throw new ThreadCreateError(409, refusal.reason, refusal.message);
    }
  }

  const requestedId = input.id && THREAD_ID_RE.test(input.id) ? input.id : undefined;
  const providerId = canonicalThreadProviderId(input.providerId);

  if (choice.kind === 'unmanaged') {
    const existingUnmanaged = findProjectEnvironmentByHostPath(ctx.db, project.id, hostId, workspacePath, requestedWorkspacePath);
    // A plugin child can assert its original environment, never choose a
    // different directory. Resolve the current Project path on the daemon
    // first, including the normal ownership checks and symlink resolution.
    assertRemoteCheckout(expectedRemoteId, workspacePath, existingUnmanaged);
    if (existingUnmanaged) {
      choice = { kind: 'reuse', environmentId: existingUnmanaged.id };
    }
  }

  async function finishEmptyThread(thread: ConversationThreadRow, lease: ConversationSendLease): Promise<ConversationThreadRow> {
    const environment = getEnvironment(ctx.db, thread.environmentId!);
    if (!getThreadProvider(providerId)) throw new ThreadCreateError(400, 'invalid-provider', `unknown thread provider: ${providerId}`);
    await validateProviderModelSelection(ctx, {
      hostId, providerId, cwd: modelCatalogCwd(environment, threadStartCwd(environment, input.cwd), dropCwd || (project?.remote && !remoteToolProxy)),
      model: input.model, reasoningLevel: input.reasoningLevel
    });
    lease.assertCurrent();
    const permissionMode = clampPermissionModeToHost(ctx.db, hostId, input.permissionMode!) ?? 'accept-edits';
    const requestedMode = input.deferFirstTurn === 'slash-plan' ? 'plan' : input.acpMode ?? 'agent';
    const idle = ctx.db.transaction(() => {
      recordThreadExecutionMode(ctx.db, { threadId: thread.id, requestedMode, effectiveMode: requestedMode });
      appendConversationThreadEvent(ctx.db, {
        threadId: thread.id, type: 'thread/prepared',
        payload: { type: 'thread/prepared', execution: {
          model: input.model, reasoningLevel: input.reasoningLevel, permissionMode,
          serviceTier: input.serviceTier, acpMode: input.acpMode
        } }
      });
      return updateConversationThreadStatus(ctx.db, thread.id, 'idle')!;
    });
    ctx.hub.emit('threads:updated', conversationThreadView(ctx, idle));
    return idle;
  }

  // A request refused for provider/model/reasoning must not leave a thread behind.
  // Validate before any row, environment or plugin event exists; launch failures
  // after this point still keep the errored thread and its history.
  await assertProviderModelBeforeCreate(ctx, {
    projectId: project.id, hostId, providerId, input, workspacePath, choice, hostOwnsCwd: Boolean(dropCwd || (project.remote && !remoteToolProxy))
  });

  if (choice.kind === 'reuse') {
    const existing = getEnvironment(ctx.db, choice.environmentId);
    if (!existing || existing.projectId !== project.id || existing.hostId !== hostId) {
      throw new ThreadCreateError(404, 'unknown-environment', 'environment is not available');
    }
    assertRemoteCheckout(expectedRemoteId, workspacePath, existing);
    const canReuseReady = existing.status === 'ready' && Boolean(existing.path);
    if (!canReuseReady && existing.workspaceProvisionType !== 'unmanaged') {
      throw new ThreadCreateError(409, 'environment_not_ready', 'environment is not ready');
    }
    // Host `runtime.environments` is in-memory. After a daemon restart a DB-ready
    // unmanaged checkout is still unregistered, so thread.start would 409. Always
    // re-attach unmanaged (provision is realpath + discover). Managed worktrees
    // stay skip-if-ready because re-provision is not idempotent.
    const needsHostAttach = !canReuseReady || existing.workspaceProvisionType === 'unmanaged';
    const thread = ctx.db.transaction(() => {
      const thread = createConversationThread(ctx.db, {
        id: requestedId,
        projectId: project.id,
        hostId,
        environmentId: existing.id,
        providerId,
        title: threadTitle(input, titlePrompt),
        titleSource: threadTitleSource(input),
        status: 'starting',
        parentThreadId: input.parentThreadId ?? null,
        visibility: input.visibility,
        originPluginId: input.originPluginId ?? null
      });
      persistConversationPluginMetadataSeed(ctx.db, thread.id, input);
      authorizedContext?.onCreated?.(thread);
      return thread;
    });
    emitPluginThreadEvent(ctx, {
      name: 'thread.created',
      threadId: thread.id,
      projectId: thread.projectId,
      providerId: thread.providerId,
      ...(input.model ? { model: input.model } : {}),
      ...(input.reasoningLevel ? { reasoningLevel: input.reasoningLevel } : {}),
      hadAttachments
    });
    return withConversationSend(ctx.db, thread.id, async lease => {
      try {
        if (needsHostAttach) {
          const provisioned = await ctx.hostHub.callHostOnlineRpc<EnvironmentProvisionResult>({
            hostId,
            command: {
              ...provisionCommandFor(existing, project, { kind: 'unmanaged' }, input.checkout, workspacePath),
              initiator: { threadId: thread.id, provisioningId: existing.id }
            }
          });
          if (expectedRemoteId !== undefined && provisioned.path !== workspacePath) {
            throw new ThreadCreateError(403, 'host-workspace-mismatch', 'The original Project checkout changed during launch.');
          }
          updateEnvironmentDiscovery(ctx.db, existing.id, {
            status: 'ready',
            path: provisioned.path,
            isGitRepo: provisioned.isGitRepo,
            isWorktree: provisioned.isWorktree,
            branchName: provisioned.branchName,
            defaultBranch: provisioned.defaultBranch,
            mergeBaseBranch: provisioned.defaultBranch
          });
        }
        lease.assertCurrent();
        if (input.deferFirstTurn) return await finishEmptyThread(thread, lease);
        if (authorizedContext?.prepareOnly) {
          updateConversationThreadStatus(ctx.db, thread.id, 'idle');
          return getConversationThread(ctx.db, thread.id)!;
        }
        const launch = await startConversationOnHost(ctx, {
          lease, hostId, project, thread, prompt: textPrompt, hostPrompt: prompt, environmentId: existing.id, input: { ...input, promptInput: resolvedPromptInput }, remoteToolProxy, dropCwd
        });
        lease.assertCurrent();
        const running = applyLoggedConversationLifecycleEvent(ctx, {
          threadId: thread.id,
          event: { type: 'run.started' }
        }).applied
          ? (getConversationThread(ctx.db, thread.id) ?? thread)
          : thread;
        ctx.hub.emit('threads:updated', conversationThreadView(ctx, running));
        requestAutoThreadTitle(ctx, input, running.id, titlePrompt);
        emitPluginThreadEvent(ctx, {
          name: 'thread.active',
          threadId: running.id,
          projectId: running.projectId,
          providerId: running.providerId,
          ...(input.model ? { model: input.model } : {}),
          ...(input.reasoningLevel ? { reasoningLevel: input.reasoningLevel } : {}),
          executionState: launch.permissionMode
        });
        return running;
      } catch (error) {
        lease.assertCurrent();
        failConversationStart(ctx, thread);
        if (!canReuseReady) updateEnvironmentStatus(ctx.db, existing.id, 'failed');
        if (error instanceof ProjectSourceUnavailableError) throw new ThreadCreateError(400, 'host-workspace-mismatch', error.message);
    if (error instanceof ThreadCreateError) throw error;
        throw mapHostError(error);
      }
    });
  }

  let created: { environment: EnvironmentRow; thread: ConversationThreadRow };
  const environmentId = crypto.randomUUID();
  const managedPath = choice.kind === 'worktree' ? await managedPathOnHost(ctx, hostId, primary?.id, environmentId, project.path) : undefined;
  let personalPath: string | undefined;
  if (choice.kind === 'personal') {
    try {
      personalPath = await resolvePersonalTargetPathOnHost(ctx, hostId, environmentId);
    } catch (error) {
      throw mapHostError(error);
    }
  }
  try {
    created = ctx.db.transaction(() => {
      const path = choice.kind === 'worktree'
        ? managedPath!
        : choice.kind === 'personal'
          ? personalPath!
          : workspacePath;
      const environment = createEnvironment(ctx.db, {
        id: environmentId,
        projectId: project.id,
        hostId,
        path,
        workspaceProvisionType: choice.kind === 'worktree' ? 'managed-worktree' : choice.kind === 'personal' ? 'personal' : 'unmanaged',
        branchName: choice.kind === 'worktree'
          ? buildManagedBranchName({ threadId: environmentId, branchSlug: choice.branchSlug })
          : null,
        baseBranch: choice.kind === 'worktree' ? choice.baseBranch ?? null : null,
        status: 'provisioning'
      });
      const thread = createConversationThread(ctx.db, {
        id: requestedId,
        projectId: project.id,
        hostId,
        environmentId: environment.id,
        providerId,
        title: threadTitle(input, titlePrompt),
        titleSource: threadTitleSource(input),
        status: 'starting',
        parentThreadId: input.parentThreadId ?? null,
        visibility: input.visibility,
        originPluginId: input.originPluginId ?? null
      });
      persistConversationPluginMetadataSeed(ctx.db, thread.id, input);
      authorizedContext?.onCreated?.(thread);
      emitPluginThreadEvent(ctx, {
        name: 'thread.created',
        threadId: thread.id,
        projectId: thread.projectId,
        providerId: thread.providerId,
        ...(input.model ? { model: input.model } : {}),
        ...(input.reasoningLevel ? { reasoningLevel: input.reasoningLevel } : {}),
        hadAttachments
      });
      return { environment, thread };
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes('UNIQUE constraint failed: environments.')) throw error;
    const path = choice.kind === 'unmanaged' ? workspacePath : null;
    const existing = path ? findProjectEnvironmentByHostPath(ctx.db, project.id, hostId, path, requestedWorkspacePath) : null;
    if (!existing) throw error;
    choice = { kind: 'reuse', environmentId: existing.id };
    const thread = ctx.db.transaction(() => {
      const thread = createConversationThread(ctx.db, {
        id: requestedId,
        projectId: project.id,
        hostId,
        environmentId: existing.id,
        providerId,
        title: threadTitle(input, titlePrompt),
        titleSource: threadTitleSource(input),
        status: 'starting',
        parentThreadId: input.parentThreadId ?? null,
        visibility: input.visibility,
        originPluginId: input.originPluginId ?? null
      });
      persistConversationPluginMetadataSeed(ctx.db, thread.id, input);
      authorizedContext?.onCreated?.(thread);
      return thread;
    });
    emitPluginThreadEvent(ctx, {
      name: 'thread.created',
      threadId: thread.id,
      projectId: thread.projectId,
      providerId: thread.providerId,
      ...(input.model ? { model: input.model } : {}),
      ...(input.reasoningLevel ? { reasoningLevel: input.reasoningLevel } : {}),
      hadAttachments
    });
    created = { environment: existing, thread };
  }

  return withConversationSend(ctx.db, created.thread.id, async lease => {
    try {
      const provisioned = await ctx.hostHub.callHostOnlineRpc<EnvironmentProvisionResult>({
        hostId,
        command: {
          ...provisionCommandFor(created.environment, project, choice, input.checkout, workspacePath),
          initiator: { threadId: created.thread.id, provisioningId: created.environment.id }
        }
      });
      updateEnvironmentDiscovery(ctx.db, created.environment.id, {
        status: 'ready',
        path: provisioned.path,
        isGitRepo: provisioned.isGitRepo,
        isWorktree: provisioned.isWorktree,
        branchName: provisioned.branchName,
        defaultBranch: provisioned.defaultBranch,
        mergeBaseBranch: provisioned.defaultBranch
      });
      lease.assertCurrent();
      if (input.deferFirstTurn) return await finishEmptyThread(created.thread, lease);
      if (authorizedContext?.prepareOnly) {
        updateConversationThreadStatus(ctx.db, created.thread.id, 'idle');
        return getConversationThread(ctx.db, created.thread.id)!;
      }
      const launch = await startConversationOnHost(ctx, {
        lease,
        hostId,
        project,
        thread: created.thread,
        prompt: textPrompt,
        hostPrompt: prompt,
        environmentId: created.environment.id,
        input: { ...input, promptInput: resolvedPromptInput },
        remoteToolProxy,
        dropCwd
      });
      lease.assertCurrent();
      const running = applyLoggedConversationLifecycleEvent(ctx, {
        threadId: created.thread.id,
        event: { type: 'run.started' }
      }).applied
        ? (getConversationThread(ctx.db, created.thread.id) ?? created.thread)
        : created.thread;
      ctx.hub.emit('threads:updated', conversationThreadView(ctx, running));
      requestAutoThreadTitle(ctx, input, running.id, titlePrompt);
      emitPluginThreadEvent(ctx, {
        name: 'thread.active',
        threadId: running.id,
        projectId: running.projectId,
        providerId: running.providerId,
        ...(input.model ? { model: input.model } : {}),
        ...(input.reasoningLevel ? { reasoningLevel: input.reasoningLevel } : {}),
        executionState: launch.permissionMode
      });
      return running;
    } catch (error) {
      lease.assertCurrent();
      failConversationStart(ctx, created.thread);
      updateEnvironmentStatus(ctx.db, created.environment.id, 'failed');
      if (error instanceof ProjectSourceUnavailableError) throw new ThreadCreateError(400, 'host-workspace-mismatch', error.message);
    if (error instanceof ThreadCreateError) throw error;
      throw mapHostError(error);
    }
  });
}

/** Trusted prepare/activate boundary. Public create never defers its first turn. */
export async function activatePreparedConversation(ctx: ProductHttpContext, input: CreateConversationInput, beforeStart: () => void): Promise<void> {
  const thread = getConversationThread(ctx.db, input.id!);
  const project = requireProject(ctx, input.projectId);
  if (!thread?.environmentId || thread.projectId !== input.projectId || thread.status !== 'idle' || thread.providerThreadId) {
    throw new Error('prepared squad member cannot activate');
  }
  await withConversationSend(ctx.db, thread.id, async lease => {
    // beforeStart runs inside startConversationOnHost after its awaits, immediately before send.
    const launch = await startConversationOnHost(ctx, { lease, hostId: thread.hostId, project, thread,
      prompt: input.input, hostPrompt: input.promptInput as PromptInput[], environmentId: thread.environmentId!, input,
      remoteToolProxy: false, beforeStart });
    lease.assertCurrent();
    const outcome = applyLoggedConversationLifecycleEvent(ctx, { threadId: thread.id, event: { type: 'run.started' } });
    if (!outcome.applied) throw new Error('prepared squad member activation transition failed');
    const running = outcome.thread;
    ctx.hub.emit('threads:updated', conversationThreadView(ctx, running));
    emitPluginThreadEvent(ctx, { name: 'thread.active', threadId: thread.id, projectId: thread.projectId,
      providerId: thread.providerId, executionState: launch.permissionMode });
  });
}

function failConversationStart(ctx: ProductHttpContext, thread: ConversationThreadRow): void {
  const outcome = applyLoggedConversationLifecycleEvent(ctx, {
    threadId: thread.id,
    event: { type: 'run.failed' }
  });
  const failed = outcome.applied ? outcome.thread : {
    ...thread,
    status: 'error' as const
  };
  ctx.hub.emit('threads:updated', conversationThreadView(ctx, failed));
  emitPluginThreadEvent(ctx, {
    name: 'thread.failed',
    threadId: failed.id,
    projectId: failed.projectId,
    providerId: failed.providerId
  });
}

export function flattenThreadInput(input: unknown): string[] {
  if (typeof input === 'string') return [input];
  if (!Array.isArray(input)) return [];
  const parts: string[] = [];
  for (const part of input) {
    if (typeof part === 'string') {
      parts.push(part);
      continue;
    }
    if (part && typeof part === 'object' && 'type' in part && (part as { type: string }).type === 'text') {
      const text = (part as { text?: unknown }).text;
      if (typeof text === 'string') parts.push(text);
    }
  }
  return parts;
}

export { getConversationThread };
