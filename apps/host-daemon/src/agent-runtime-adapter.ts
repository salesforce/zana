import { ModelDiscoveryLane } from './model-discovery-lane.js';
import { mkdirSync } from 'node:fs';
import { createSkillSnapshotStore } from './skill-snapshots.js';
import { join } from 'node:path';
import { resolveZccDataDir } from './host-config.js';
import { sessionPluginMcpServers } from './mcp-config.js';
import type { HostBridgeLaunch, HostEventEnvelope, ProviderHealthResult, ProviderListModelsResult, ThreadSettingsUpdateResult } from '@zana-ai/zcc-contracts/host-rpc';
import type { HostDaemonAcpLaunchSpec } from '@zana-ai/zcc-host-daemon-contract';
import {
  createAgentRuntime,
  resolveBuiltInAcpLaunchSpec,
  type AgentRuntime,
  type AgentRuntimeBridgeLaunch,
  type AgentRuntimeOptions
} from '@zana-ai/zcc-agent-runtime';
import { ensurePluginProcessDataDir } from '@zana-ai/zcc-agent-process-utils';
import { createFakeAgentRuntime, fakeProviderEnabled } from './fake-runtime.js';
import {
  hashInjectedSkillCatalog,
  loadRuntimeSkillRoots,
  type AutomatedSkillSelection
} from './injected-skill-roots.js';
import { ensureCachedPluginHostArtifact, type FetchPluginHostArtifact } from './plugin-host-artifact-cache.js';
import { silentArtifactCacheLogger, type ArtifactCacheLogger } from './node-artifact-cache.js';
import {
  encodeClientTurnRequestIdNumber,
  sanitizeSessionMcpServers,
  type SessionMcpServer,
  type PermissionMode,
  type PendingInteractionCreate,
  type PendingInteractionResolution,
  type ReasoningLevel,
  type RuntimeThreadExecutionOptions,
  type ThreadEvent,
  type ToolCallRequest,
  type ToolCallResponse,
  type DynamicTool
} from '@zana-ai/zcc-domain/thread-runtime';
import type { AppConfig } from '@zana-ai/zcc-domain/product';
import { HostCommandError } from './host-command-error.js';
import { deliverSubmittedTurn } from './submitted-turn-delivery.js';
import { ThreadSerialChain } from './thread-serial-chain.js';
import { syncProviderBridgeRecordDirEnv } from './provider-bridge-record-env.js';
import { bridgeEnvPassthroughDefaults } from './harness/bridge-env-defaults.js';
import type { ThreadRuntimeAdapter } from './thread-runtime-types.js';
import type { ThreadArchiveInput, ThreadResumeInput, ThreadRewindPrepareInput, ThreadWorkInput } from './command-dispatch.js';
import { packedBridgeBundleDir } from './packed-bridge-dir.js';
import {
  REMOTE_TOOL_PROXY_DISALLOWED_TOOLS,
  REMOTE_TOOL_PROXY_DYNAMIC_TOOLS,
  REMOTE_TOOL_PROXY_INSTRUCTIONS,
  isRemoteProxyTool,
  buildThreadRemoteProxy,
  remoteProxyToolCallResponse,
  usesRemoteToolProxy,
  type ThreadRemoteProxy
} from './remote-tool-proxy.js';

export const DEFAULT_THREAD_EXECUTION_OPTIONS: RuntimeThreadExecutionOptions = {
  model: 'default',
  serviceTier: 'default',
  reasoningLevel: 'medium',
  workflowsEnabled: false,
  permissionMode: 'full',
  permissionScope: 'full',
  approvalReviewer: null,
  permissionEscalation: null
};

/**
 * A thread start is an unattended worker when it is headless, scheduled, or an
 * autonomous team run. Bridges use the resulting `sessionKind` to enforce
 * their own automated-session admission policy.
 */
export function isAutomatedThreadStart(
  input: Pick<ThreadWorkInput, 'headless' | 'scheduled' | 'autonomous'>
): boolean {
  return Boolean(input.headless || input.scheduled || input.autonomous);
}

/**
 * Session-kind admission: an automated start is isolated from the user's
 * interactive config unless it explicitly opted out via `useUserConfig`.
 */
export function isIsolatedAutomatedStart(
  input: Pick<ThreadWorkInput, 'headless' | 'scheduled' | 'autonomous' | 'useUserConfig'>
): boolean {
  return isAutomatedThreadStart(input) && input.useUserConfig !== true;
}

function automatedSkillSelection(input: { automatedSkillIds?: readonly string[] }): AutomatedSkillSelection | undefined {
  return input.automatedSkillIds ? { skillIds: input.automatedSkillIds } : undefined;
}

function skillSelectionForStart(input: ThreadWorkInput): AutomatedSkillSelection | undefined {
  return automatedSkillSelection(input) ?? (isAutomatedThreadStart(input) ? { skillIds: [] } : undefined);
}

export function mergeSessionTooling(input: {
  remoteProxy: boolean;
  dynamicTools?: DynamicTool[];
  instructions?: string;
  /** Plugin MCP servers already selected by the single enablement rule; validated here before the wire. */
  mcpServers?: readonly unknown[];
}): {
  disallowedTools?: readonly string[];
  instructions?: string;
  dynamicTools?: DynamicTool[];
  mcpServers?: SessionMcpServer[];
} {
  const pluginTools = input.dynamicTools ?? [];
  const pluginInstructions = input.instructions?.trim();
  const mcpServers = sanitizeSessionMcpServers(input.mcpServers ?? []);
  const mcpPart = mcpServers.length > 0 ? { mcpServers } : {};
  if (input.remoteProxy) {
    return {
      disallowedTools: REMOTE_TOOL_PROXY_DISALLOWED_TOOLS,
      instructions: [REMOTE_TOOL_PROXY_INSTRUCTIONS, pluginInstructions].filter(Boolean).join('\n\n'),
      dynamicTools: [...REMOTE_TOOL_PROXY_DYNAMIC_TOOLS, ...pluginTools],
      ...mcpPart
    };
  }
  if (pluginTools.length === 0 && !pluginInstructions && mcpServers.length === 0) return {};
  return {
    ...(pluginInstructions ? { instructions: pluginInstructions } : {}),
    ...(pluginTools.length > 0 ? { dynamicTools: pluginTools } : {}),
    ...mcpPart
  };
}

export type CreateAgentRuntimeFn = (options: AgentRuntimeOptions) => AgentRuntime;

function permissionPolicy(
  mode: RuntimeThreadExecutionOptions['permissionMode']
): Pick<
  RuntimeThreadExecutionOptions,
  'permissionMode' | 'permissionScope' | 'approvalReviewer' | 'permissionEscalation'
> {
  if (mode === 'accept-edits') {
    return {
      permissionMode: 'accept-edits',
      permissionScope: 'workspace',
      approvalReviewer: 'user',
      permissionEscalation: 'ask'
    };
  }
  if (mode === 'auto') {
    return {
      permissionMode: 'auto',
      permissionScope: 'workspace',
      approvalReviewer: 'automatic',
      permissionEscalation: 'ask'
    };
  }
  return {
    permissionMode: 'full',
    permissionScope: 'full',
    approvalReviewer: null,
    permissionEscalation: null
  };
}

export function threadExecutionOptions(input: {
  permissionMode?: RuntimeThreadExecutionOptions['permissionMode'];
  model?: string;
  reasoningLevel?: ReasoningLevel;
  serviceTier?: string;
  permissionEscalation?: 'ask' | 'deny' | null;
}): RuntimeThreadExecutionOptions {
  const mode = input.permissionMode ?? DEFAULT_THREAD_EXECUTION_OPTIONS.permissionMode;
  const policy = permissionPolicy(mode);
  const permissionEscalation =
    policy.permissionEscalation === null
      ? null
      : input.permissionEscalation === 'ask' || input.permissionEscalation === 'deny'
        ? input.permissionEscalation
        : policy.permissionEscalation;
  return {
    ...DEFAULT_THREAD_EXECUTION_OPTIONS,
    ...policy,
    permissionEscalation,
    ...(input.model ? { model: input.model } : {}),
    ...(input.serviceTier ? { serviceTier: input.serviceTier } : {}),
    ...(input.reasoningLevel ? { reasoningLevel: input.reasoningLevel } : {})
  } as RuntimeThreadExecutionOptions;
}

/** Persona MCP allowlist (main-resolved, includes `zcc-inbox`) carried in provider options, if any. */
export function personaMcpAllowlist(providerOptions: Record<string, unknown> | undefined): string[] | undefined {
  const raw = providerOptions?.mcpAllowlist;
  if (!Array.isArray(raw)) return undefined;
  return raw.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0);
}

/**
 * Persona-scoped plugin MCP injection. No allowlist = every enabled always-on server (unchanged).
 * An allowlist narrows to exactly the covered registry servers. Automated starts inject none
 * (the isolated session never exceeds the list). `externallyProvided` lists the allowlist
 * entries Zana really injects, so the Claude bridge can tell "provided" from "missing".
 */
export function personaScopedMcp(
  providerOptions: Record<string, unknown> | undefined,
  automated: boolean
): { mcpServers: SessionMcpServer[]; providerOptions: Record<string, unknown> | undefined } {
  const allowlist = personaMcpAllowlist(providerOptions);
  if (allowlist === undefined) {
    return { mcpServers: automated ? [] : sessionPluginMcpServers(), providerOptions };
  }
  const externallyProvided = automated
    ? []
    : allowlist.filter((entry) => sessionPluginMcpServers([entry]).length > 0);
  return {
    mcpServers: automated ? [] : sessionPluginMcpServers(allowlist),
    providerOptions: { ...providerOptions, mcpExternallyProvided: externallyProvided }
  };
}

function isProviderOptionsBag(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function executionOptions(input: {
  permissionMode?: RuntimeThreadExecutionOptions['permissionMode'];
  model?: string;
  reasoningLevel?: ReasoningLevel;
  serviceTier?: string;
  acpMode?: string;
  claudeCodePermissionMode?: 'plan';
  providerOptions?: Record<string, unknown>;
  permissionEscalation?: 'ask' | 'deny' | null;
}): RuntimeThreadExecutionOptions {
  const providerOptions: Record<string, unknown> = {
    ...(isProviderOptionsBag(input.providerOptions) ? input.providerOptions : {}),
    ...(input.acpMode ? { acpMode: input.acpMode } : {})
  };
  return {
    ...threadExecutionOptions(input),
    ...(input.claudeCodePermissionMode
      ? { claudeCodePermissionMode: input.claudeCodePermissionMode }
      : {}),
    ...(Object.keys(providerOptions).length > 0 ? { providerOptions } : {})
  };
}

function acpLaunchSpecFromProviderOptions(
  providerOptions?: Record<string, unknown>
): HostDaemonAcpLaunchSpec | undefined {
  const spec = providerOptions?.acpLaunchSpec;
  return isProviderOptionsBag(spec) ? (spec as HostDaemonAcpLaunchSpec) : undefined;
}

function toRuntimeBridgeLaunch(
  launch: HostBridgeLaunch,
  dataDir: string,
  artifactPath?: string
): AgentRuntimeBridgeLaunch {
  const source =
    launch.source.kind === 'artifact'
      ? {
          kind: 'artifact' as const,
          digest: launch.source.digest,
          artifactPath: artifactPath ?? ''
        }
      : launch.source;
  return {
    pluginId: launch.pluginId,
    ...(launch.envPassthrough ? { envPassthrough: launch.envPassthrough } : {}),
    ...(launch.providerOptions ? { providerOptions: launch.providerOptions } : {}),
    dataDir,
    source,
    capabilities: {
      supportsServiceTier: launch.capabilities.supportsServiceTier,
      permissionModes: launch.capabilities.permissionModes as PermissionMode[],
      supportsThreadArchive: launch.capabilities.supportsThreadArchive,
      supportsThreadRename: launch.capabilities.supportsThreadRename,
      fork: launch.capabilities.fork as AgentRuntimeBridgeLaunch['capabilities']['fork']
    }
  };
}

export async function resolveRuntimeBridgeLaunch(args: {
  launch: HostBridgeLaunch;
  daemonDataDir: string;
  fetchPluginHostArtifact?: FetchPluginHostArtifact;
  logger?: ArtifactCacheLogger;
}): Promise<AgentRuntimeBridgeLaunch> {
  const dataDir = await ensurePluginProcessDataDir({
    daemonDataDir: args.daemonDataDir,
    pluginId: args.launch.pluginId,
    kind: 'bridge-data'
  });
  if (args.launch.source.kind === 'daemon-bundled') {
    return toRuntimeBridgeLaunch(args.launch, dataDir);
  }
  if (!args.fetchPluginHostArtifact) {
    throw new Error('plugin host artifact fetch is not configured');
  }
  const artifactPath = await ensureCachedPluginHostArtifact({
    dataDir: args.daemonDataDir,
    pluginId: args.launch.pluginId,
    digest: args.launch.source.digest,
    byteLength: args.launch.source.byteLength,
    fetchArtifact: args.fetchPluginHostArtifact,
    logger: args.logger ?? silentArtifactCacheLogger
  });
  return toRuntimeBridgeLaunch(args.launch, dataDir, artifactPath);
}

/** The runtime's error for a thread whose provider session is already gone. */
function isMissingProviderSession(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('No provider associated with thread');
}

function isInFlightRetryEvent(event: ThreadEvent): boolean {
  if (event.type === 'provider/error') return event.willRetry === true;
  if (event.type === 'system/error') return event.reconnectAttempt !== undefined;
  return false;
}

/** Host envelope for a runtime thread event. Retrying errors stay in-flight. */
export function mapRuntimeThreadEvent(event: ThreadEvent): HostEventEnvelope {
  if (event.type === 'turn/completed') {
    return { threadId: event.threadId, kind: 'turn.completed', payload: event };
  }
  if (event.type === 'turn/started' || isInFlightRetryEvent(event)) {
    return { threadId: event.threadId, kind: 'thread.event', payload: event };
  }
  return {
    threadId: event.threadId,
    kind: event.type.includes('error') ? 'turn.failed' : 'thread.event',
    payload: event
  };
}

/**
 * AgentRuntime-backed thread adapter. Does not import PtyManager, LaunchProvider,
 * or the PTY harness registry — those stay on the legacyAgentSession path.
 */
export function createAgentRuntimeAdapter(options: {
  emit: (event: HostEventEnvelope) => void;
  dataDir?: string;
  /** Live Settings read so provider-bridge record mode can follow the Debug toggle. */
  loadConfig?: () => AppConfig;
  createRuntime?: CreateAgentRuntimeFn;
  /** New launches use a fresh bridge after an owner changes machine credentials. */
  getEnvironmentRevision?: () => string | undefined;
  /**
   * Packed join artifact directory (worker + Pi bridge). Defaults to the
   * sibling files next to this module when present — so a remote `join.mjs`
   * does not `import.meta.resolve` workspace packages.
   */
  bridgeBundleDir?: string;
  /** Global `AppConfig.remoteDefaultPath` — same fallback Explorer / ssh -t use. */
  getRemoteDefaultPath?: () => string | undefined;
  onInteractiveRequest?: (request: PendingInteractionCreate) => Promise<PendingInteractionResolution>;
  onPluginToolCall?: (request: ToolCallRequest) => Promise<ToolCallResponse>;
  onNativeToolDecision?: AgentRuntimeOptions['onNativeToolDecision'];
  /** Observational tool completion (OBL-011); fire-and-forget, scoped to a live thread on this runtime. */
  onNativeToolSettled?: AgentRuntimeOptions['onNativeToolSettled'];
  fetchPluginHostArtifact?: FetchPluginHostArtifact;
  artifactCacheLogger?: ArtifactCacheLogger;
  onProcessExit?: (info: {
    providerId: string;
    threads: Array<{ threadId: string }>;
    code: number | null;
    expected: boolean;
    signal: string | null;
    stderr: string | null;
  }) => void;
}): ThreadRuntimeAdapter {
  const runtimes = new Map<string, AgentRuntime>();
  const modelDiscovery = new ModelDiscoveryLane();
  const discoveryRuntimes = new Set<AgentRuntime>();
  const environmentRuntimes = new Set<string>();
  const runtimeMeta = new Map<string, { catalogHash: string; cwd: string }>();
  const threadLocation = new Map<string, { environmentId: string; projectId: string; cwd: string; status: 'active' | 'idle' | 'error' }>();
  const remoteProxyByThread = new Map<string, ThreadRemoteProxy>();
  // Self-expiring idle-sweep holds (epoch ms) set by the server. Kept across
  // stop/resume on purpose: a lazily resumed thread is still held until expiry.
  const retainUntilByThread = new Map<string, number>();
  const isThreadHeld = (threadId: string, nowMs: number): boolean => {
    const until = retainUntilByThread.get(threadId);
    if (until === undefined) return false;
    if (until > nowMs) return true;
    retainUntilByThread.delete(threadId);
    return false;
  };
  // Per-thread serial chain: submitTurn (and the steer it may become),
  // stopWork and updateThreadSettings run strictly in arrival order, so a
  // settings change can never interleave with a turn start or a stop.
  const threadChain = new ThreadSerialChain();
  // Submits queued or running per thread; keeps the snapshot's 'active' status.
  const submitsInFlight = new Map<string, number>();
  // A start or resume still constructing its provider session. A stop that
  // lands meanwhile cannot release a session the runtime does not know yet,
  // so it is recorded here and carried out when the construction settles.
  const pendingStarts = new Map<string, { stopRequested: boolean }>();
  const createRuntime = options.createRuntime
    ?? (fakeProviderEnabled() ? createFakeAgentRuntime : createAgentRuntime);
  const bridgeBundleDir = options.bridgeBundleDir ?? packedBridgeBundleDir();
  const storageRoot = join(options.dataDir ?? '/tmp/zcc-thread-runtime', 'thread-storage');
  mkdirSync(storageRoot, { recursive: true });
  const skillDataDir = options.dataDir ?? storageRoot;
  const skillSnapshots = createSkillSnapshotStore(skillDataDir);
  const daemonDataDir = options.dataDir ?? '/tmp/zcc-thread-runtime';
  let disposeTask: Promise<void> | undefined;

  function syncProviderBridgeRecording(): void {
    if (!options.loadConfig) return;
    syncProviderBridgeRecordDirEnv({
      enabled: options.loadConfig().providerBridgeRecordingEnabled === true,
      dataDir: options.dataDir ?? resolveZccDataDir(),
      env: process.env
    });
  }

  async function resolveLaunch(launch: HostBridgeLaunch): Promise<AgentRuntimeBridgeLaunch> {
    const resolved = await resolveRuntimeBridgeLaunch({
      launch,
      daemonDataDir,
      fetchPluginHostArtifact: options.fetchPluginHostArtifact,
      logger: options.artifactCacheLogger
    });
    const envPassthroughDefaults = options.loadConfig
      ? bridgeEnvPassthroughDefaults(options.loadConfig(), resolved.envPassthrough)
      : undefined;
    const withDefaults = envPassthroughDefaults ? { ...resolved, envPassthroughDefaults } : resolved;
    const environmentRevision = options.getEnvironmentRevision?.();
    return environmentRevision ? { ...withDefaults, environmentRevision } : withDefaults;
  }

  function effectiveAcpLaunchSpec(providerId: string, bridgeLaunch?: HostBridgeLaunch, providerOptions?: Record<string, unknown>): HostDaemonAcpLaunchSpec | undefined {
    const explicit = acpLaunchSpecFromProviderOptions(providerOptions)
      ?? acpLaunchSpecFromProviderOptions(bridgeLaunch?.providerOptions);
    if (explicit !== undefined) return explicit;
    const nativeBinaries = Object.fromEntries(Object.entries(options.loadConfig?.().harnesses?.byId ?? {})
      .map(([id, value]) => [id, value.binary]));
    return resolveBuiltInAcpLaunchSpec(providerId, nativeBinaries);
  }

  function environmentHasThreads(environmentId: string): boolean {
    for (const location of threadLocation.values()) {
      if (location.environmentId === environmentId) return true;
    }
    return false;
  }

  function createEnvironmentRuntime(cwd: string): AgentRuntime {
    const runtime = createRuntime({
      workspacePath: cwd,
      threadStorageRootPath: storageRoot,
      additionalWorkspaceWriteRoots: [storageRoot],
      skillRoots: loadRuntimeSkillRoots(skillDataDir),
      ...(bridgeBundleDir ? { bridgeBundleDir } : {}),
      onEvent: (event) => {
        const location = threadLocation.get(event.threadId);
        if (location && event.type === 'turn/completed' && !('parentToolCallId' in event && event.parentToolCallId)) {
          location.status = event.status === 'failed' ? 'error' : 'idle';
        }
        options.emit(mapRuntimeThreadEvent(event));
      },
      onToolCall: async (request) => {
        const proxy = remoteProxyByThread.get(request.threadId);
        if (proxy && isRemoteProxyTool(request.tool)) {
          return remoteProxyToolCallResponse(
            proxy.remote,
            proxy.defaultPath,
            request.tool,
            request.arguments
          );
        }
        if (options.onPluginToolCall) {
          try {
            return await options.onPluginToolCall(request);
          } catch (error) {
            return {
              success: false,
              contentItems: [{
                type: 'inputText',
                text: `Tool "${request.tool}" failed: ${error instanceof Error ? error.message : String(error)}`
              }]
            };
          }
        }
        return {
          contentItems: [{ type: 'inputText', text: 'ok' }],
          success: true
        };
      },
      ...(options.onInteractiveRequest ? { onInteractiveRequest: options.onInteractiveRequest } : {}),
      onNativeToolDecision: async (request, signal) => {
        const location = threadLocation.get(request.threadId);
        const session = runtime.getProviderSession(request.threadId);
        if (signal.aborted || !options.onNativeToolDecision || !location
          || runtimes.get(location.environmentId) !== runtime || location.projectId !== request.projectId
          || location.environmentId !== request.environmentId || session?.providerId !== request.providerId
          || session.providerThreadId !== request.providerThreadId) {
          return { action: 'deny', reason: 'native policy thread is not live on this runtime' };
        }
        const decision = await options.onNativeToolDecision(request, signal);
        const current = runtime.getProviderSession(request.threadId);
        if (signal.aborted || threadLocation.get(request.threadId) !== location
          || runtimes.get(location.environmentId) !== runtime || current?.providerId !== session.providerId
          || current.providerThreadId !== session.providerThreadId) {
          return { action: 'deny', reason: 'native policy session ended' };
        }
        return decision;
      },
      ...(options.onNativeToolSettled ? {
        onNativeToolSettled: event => {
          const location = threadLocation.get(event.threadId);
          const session = runtime.getProviderSession(event.threadId);
          if (!location || runtimes.get(location.environmentId) !== runtime
            || location.projectId !== event.projectId || location.environmentId !== event.environmentId
            || session?.providerId !== event.providerId || session.providerThreadId !== event.providerThreadId) return;
          options.onNativeToolSettled!(event);
        }
      } : {}),
      onProcessExit: info => {
        for (const thread of info.threads) {
          const location = threadLocation.get(thread.threadId);
          if (location && !info.expected) location.status = 'error';
        }
        options.onProcessExit?.(info);
      }
    });
    return runtime;
  }

  function runtimeFor(environmentId: string, cwd: string, isEnvironment = true): AgentRuntime {
    if (isEnvironment) environmentRuntimes.add(environmentId);
    const catalogHash = hashInjectedSkillCatalog(skillDataDir);
    const existing = runtimes.get(environmentId);
    const meta = runtimeMeta.get(environmentId);
    if (existing && meta) {
      if (meta.catalogHash === catalogHash) return existing;
      if (environmentHasThreads(environmentId) || existing.hasOpenBackgroundWork()) {
        return existing;
      }
      void existing.shutdown().then(() => skillSnapshots.release(existing)).catch(() => undefined);
      runtimes.delete(environmentId);
    }
    const runtime = createEnvironmentRuntime(cwd);
    runtimes.set(environmentId, runtime);
    runtimeMeta.set(environmentId, { catalogHash, cwd });
    return runtime;
  }

  async function constructSession<T>(threadId: string, run: () => Promise<T>): Promise<T> {
    const pending = { stopRequested: false };
    pendingStarts.set(threadId, pending);
    try {
      const result = await run();
      if (pending.stopRequested) {
        await releaseStoppedThread(threadId);
        throw new HostCommandError('thread_stopped', 'thread was stopped while it was starting');
      }
      return result;
    } catch (error) {
      if (pending.stopRequested && !(error instanceof HostCommandError && error.code === 'thread_stopped')) {
        await releaseStoppedThread(threadId);
      }
      throw error;
    } finally {
      if (pendingStarts.get(threadId) === pending) pendingStarts.delete(threadId);
    }
  }

  async function releaseStoppedThread(threadId: string): Promise<void> {
    const location = threadLocation.get(threadId);
    if (location) {
      try {
        // Releases the provider session, and with it a thread-scoped process.
        await runtimeFor(location.environmentId, location.cwd).stopThread({ threadId });
      } catch (error) {
        // A failed construction already dropped its session; anything else
        // keeps the bookkeeping so a later stop can retry the release.
        if (!isMissingProviderSession(error)) {
          console.warn(`[host-daemon] could not release stopped thread ${threadId}:`, error);
          return;
        }
      }
    }
    threadLocation.delete(threadId);
    remoteProxyByThread.delete(threadId);
    threadChain.release(threadId);
  }

  function runtimeForThread(threadId: string): AgentRuntime {
    const location = threadLocation.get(threadId);
    if (!location) {
      throw new HostCommandError('unknown_thread', 'thread is not running on this host');
    }
    return runtimeFor(location.environmentId, location.cwd);
  }

  return {
    async listModels(input: {
      providerId: string;
      bridgeLaunch: HostBridgeLaunch;
      cwd?: string;
      lazy?: boolean;
    }): Promise<ProviderListModelsResult> {
      const acpLaunchSpec = effectiveAcpLaunchSpec(input.providerId, input.bridgeLaunch);
      return modelDiscovery.run(JSON.stringify({ ...input, acpLaunchSpec }), async () => {
        syncProviderBridgeRecording();
        const workspaceCwd = input.cwd ?? join(storageRoot, 'model-list', input.providerId);
        if (!input.cwd) mkdirSync(workspaceCwd, { recursive: true });
        const runtime = createEnvironmentRuntime(workspaceCwd);
        discoveryRuntimes.add(runtime);
        try {
          const listed = await runtime.listModels({
            providerId: input.providerId,
            bridgeLaunch: await resolveLaunch(input.bridgeLaunch),
            ...(acpLaunchSpec === undefined ? {} : { acpLaunchSpec }),
            ...(input.cwd ? { cwd: input.cwd } : {}),
            ...(input.lazy === true ? { lazy: true } : {})
          });
          return {
            models: listed.models,
            selectedOnlyModels: listed.selectedOnlyModels,
            ...(listed.detail ? { detail: listed.detail } : {}),
            ...(listed.acpMode ? { acpMode: listed.acpMode } : {})
          };
        } finally {
          discoveryRuntimes.delete(runtime);
          await runtime.shutdown();
        }
      });
    },
    async providerHealth(input: {
      providerId: string;
      bridgeLaunch: HostBridgeLaunch;
      cwd?: string;
    }): Promise<ProviderHealthResult> {
      const acpLaunchSpec = effectiveAcpLaunchSpec(input.providerId, input.bridgeLaunch);
      return modelDiscovery.run(JSON.stringify({ operation: 'health', ...input, acpLaunchSpec }), async () => {
        syncProviderBridgeRecording();
        const workspaceCwd = input.cwd ?? join(storageRoot, 'provider-health', input.providerId);
        if (!input.cwd) mkdirSync(workspaceCwd, { recursive: true });
        // Health owns no threads. Release its bridge after every check rather
        // than retaining an idle process for each changed executable setting.
        const runtime = createEnvironmentRuntime(workspaceCwd);
        discoveryRuntimes.add(runtime);
        try {
          return await runtime.providerHealth({
            providerId: input.providerId,
            ...(acpLaunchSpec === undefined ? {} : { acpLaunchSpec }),
            bridgeLaunch: await resolveLaunch(input.bridgeLaunch),
            ...(input.cwd ? { cwd: input.cwd } : {})
          });
        } finally {
          try { await runtime.shutdown(); } catch { /* Preserve the health result or its actionable failure. */ }
          discoveryRuntimes.delete(runtime);
        }
      });
    },
    async startWork(input: ThreadWorkInput) {
      syncProviderBridgeRecording();
      const acpLaunchSpec = effectiveAcpLaunchSpec(input.providerId, input.bridgeLaunch, input.providerOptions);
      const runtime = runtimeFor(input.environmentId, input.cwd);
      threadLocation.set(input.threadId, { environmentId: input.environmentId, projectId: input.projectId, cwd: input.cwd, status: 'active' });
      const remoteProxy = usesRemoteToolProxy(input);
      if (remoteProxy && input.remote) {
        remoteProxyByThread.set(
          input.threadId,
          buildThreadRemoteProxy(input.remote, options.getRemoteDefaultPath?.())
        );
      } else {
        remoteProxyByThread.delete(input.threadId);
      }
      const startMcp = personaScopedMcp(input.providerOptions, isIsolatedAutomatedStart(input));
      try {
        const result = await constructSession(input.threadId, async () => runtime.startThread({
          skillRoots: await skillSnapshots.capture(runtime, skillSelectionForStart(input)),
          environmentId: input.environmentId,
          threadId: input.threadId,
          projectId: input.projectId,
          providerId: input.providerId,
          input: input.input,
          clientRequestId: input.clientRequestId ?? encodeClientTurnRequestIdNumber({ value: Date.now() }),
          options: executionOptions({
            permissionMode: input.permissionMode,
            model: input.model,
            reasoningLevel: input.reasoningLevel,
            serviceTier: input.serviceTier,
            acpMode: input.acpMode,
            claudeCodePermissionMode: input.claudeCodePermissionMode,
            providerOptions: startMcp.providerOptions
          }),
          ...(acpLaunchSpec !== undefined
            ? { acpLaunchSpec }
            : {}),
          ...(input.providerThreadId ? {
            fork: {
              sourceProviderThreadId: input.providerThreadId,
              ...(input.providerCheckpointId
                ? { sourceProviderCheckpointId: input.providerCheckpointId }
                : {})
            }
          } : {}),
          ...(input.bridgeLaunch ? { bridgeLaunch: await resolveLaunch(input.bridgeLaunch) } : {}),
          ...(isIsolatedAutomatedStart(input) ? { sessionKind: 'automated' as const } : {}),
          ...mergeSessionTooling({
            remoteProxy,
            dynamicTools: input.dynamicTools,
            instructions: input.instructions,
            mcpServers: startMcp.mcpServers
          })
        }));
        const location = threadLocation.get(input.threadId);
        if (location?.status === 'active') location.status = 'idle';
        return {
          providerThreadId: result.providerThreadId,
          ...(result.sessionRestorable !== undefined ? { sessionRestorable: result.sessionRestorable } : {})
        };
      } catch (error) {
        const location = threadLocation.get(input.threadId);
        if (location) location.status = 'error';
        throw error;
      }
    },
    async submitTurn(input) {
      submitsInFlight.set(input.threadId, (submitsInFlight.get(input.threadId) ?? 0) + 1);
      try {
        await threadChain.run(input.threadId, async () => {
          const runtime = runtimeForThread(input.threadId);
          const options = executionOptions({
            permissionMode: input.permissionMode,
            model: input.model,
            reasoningLevel: input.reasoningLevel,
            serviceTier: input.serviceTier,
            acpMode: input.acpMode,
            claudeCodePermissionMode: input.claudeCodePermissionMode,
            providerOptions: input.providerOptions,
            permissionEscalation: input.permissionEscalation
          });
          const payload = {
            threadId: input.threadId,
            input: input.input,
            clientRequestId: input.clientRequestId ?? encodeClientTurnRequestIdNumber({ value: Date.now() }),
            options
          };
          await deliverSubmittedTurn(runtime, payload, { mode: input.mode, expectedTurnId: input.expectedTurnId });
        });
      } catch (error) {
        if (input.mode === 'steer-strict') throw error;
        const location = threadLocation.get(input.threadId);
        if (location) location.status = 'error';
        throw error;
      } finally {
        const remaining = (submitsInFlight.get(input.threadId) ?? 1) - 1;
        if (remaining > 0) submitsInFlight.set(input.threadId, remaining);
        else submitsInFlight.delete(input.threadId);
      }
    },
    async resumeWork(input: ThreadResumeInput) {
      syncProviderBridgeRecording();
      const acpLaunchSpec = effectiveAcpLaunchSpec(input.providerId, input.bridgeLaunch, input.providerOptions);
      const runtime = runtimeFor(input.environmentId, input.cwd);
      threadLocation.set(input.threadId, { environmentId: input.environmentId, projectId: input.projectId, cwd: input.cwd, status: 'active' });
      const resumeMcp = personaScopedMcp(input.providerOptions, input.sessionKind === 'automated');
      try {
        const result = await constructSession(input.threadId, async () => runtime.resumeThread({
          skillRoots: await skillSnapshots.capture(runtime, automatedSkillSelection(input)),
          environmentId: input.environmentId,
          threadId: input.threadId,
          projectId: input.projectId,
          providerId: input.providerId,
          providerThreadId: input.providerThreadId,
          options: executionOptions({
            permissionMode: input.permissionMode,
            model: input.model,
            reasoningLevel: input.reasoningLevel,
            serviceTier: input.serviceTier,
            acpMode: input.acpMode,
            claudeCodePermissionMode: input.claudeCodePermissionMode,
            providerOptions: resumeMcp.providerOptions
          }),
          ...(acpLaunchSpec !== undefined
            ? { acpLaunchSpec }
            : {}),
          ...(input.bridgeLaunch ? { bridgeLaunch: await resolveLaunch(input.bridgeLaunch) } : {}),
          ...(input.sessionKind === 'automated' ? { sessionKind: 'automated' as const } : {}),
          ...mergeSessionTooling({
            remoteProxy: false,
            dynamicTools: input.dynamicTools,
            instructions: input.instructions,
            mcpServers: resumeMcp.mcpServers
          }),
          ...(input.requireNativeLoad === true ? { requireNativeLoad: true as const } : {})
        }));
        const location = threadLocation.get(input.threadId);
        if (location?.status === 'active') location.status = 'idle';
        return {
          providerThreadId: result.providerThreadId,
          ...(input.requireNativeLoad === true ? { nativeLoaded: result.nativeLoaded === true } : {})
        };
      } catch (error) {
        const location = threadLocation.get(input.threadId);
        if (location) location.status = 'error';
        throw error;
      }
    },
    async resizeWork() {
      /* AgentRuntime has no PTY geometry. */
    },
    async writeWork() {
      /* Follow-up turns use submitTurn, not raw PTY writes. */
    },
    async stopWork(input) {
      const pending = pendingStarts.get(input.threadId);
      if (pending) {
        // The start owns the release; it runs as soon as construction settles.
        pending.stopRequested = true;
        return;
      }
      // Recorded before queueing so a settings change already waiting or
      // running learns about the stop and cannot report success (stop wins).
      threadChain.markStop(input.threadId);
      await threadChain.run(input.threadId, async () => {
        try {
          const runtime = runtimeForThread(input.threadId);
          await runtime.stopThread({ threadId: input.threadId });
          threadLocation.delete(input.threadId);
          remoteProxyByThread.delete(input.threadId);
        } finally {
          if (!threadLocation.has(input.threadId)) threadChain.release(input.threadId);
        }
      });
    },
    async updateThreadSettings(input) {
      const stopEpochAtEnqueue = threadChain.stopEpoch(input.threadId);
      return threadChain.run(input.threadId, async (): Promise<ThreadSettingsUpdateResult> => {
        const prior = threadChain.getLastResult<ThreadSettingsUpdateResult>(input.threadId, input.revision);
        // A repeat answers from the stored result and never re-runs a cancel or interrupt.
        if (prior !== undefined) return prior;
        const stopped = (): ThreadSettingsUpdateResult => ({ status: 'failed', revision: input.revision, reason: 'stopped' });
        let result: ThreadSettingsUpdateResult;
        if (threadChain.stopEpoch(input.threadId) !== stopEpochAtEnqueue) {
          result = stopped();
        } else {
          // Resolved before the try: an unknown thread is not an unknown outcome and pins nothing.
          const runtime = runtimeForThread(input.threadId);
          try {
            result = await runtime.updateThreadSettings({
              threadId: input.threadId,
              revision: input.revision,
              ...(input.fromMode !== undefined ? { fromMode: input.fromMode } : {}),
              options: input.options
            });
          } catch (error) {
            // Outcome unknown: pin a failed result so a repeat never re-runs the interrupt.
            threadChain.setLastResult(input.threadId, input.revision, {
              status: 'failed', revision: input.revision, reason: 'unknown-outcome'
            });
            throw error;
          }
          if (threadChain.stopEpoch(input.threadId) !== stopEpochAtEnqueue) result = stopped();
        }
        threadChain.setLastResult(input.threadId, input.revision, result);
        return result;
      });
    },
    async cancelPlan(input) {
      if (!threadLocation.has(input.threadId)) return false;
      const runtime = runtimeForThread(input.threadId);
      if (runtime.getActiveTurnId(input.threadId) !== input.expectedTurnId) return false;
      await runtime.stopThread({ threadId: input.threadId });
      const cancelled = runtime.getActiveTurnId(input.threadId) !== input.expectedTurnId;
      if (cancelled) {
        threadLocation.delete(input.threadId);
        remoteProxyByThread.delete(input.threadId);
        threadChain.release(input.threadId);
      }
      return cancelled;
    },
    async stopBackgroundTask(input) {
      if (!threadLocation.has(input.threadId)) return false;
      const result = await runtimeForThread(input.threadId).stopBackgroundTask({ threadId: input.threadId, itemId: input.itemId });
      return result.stopped;
    },
    async prepareRewind(input: ThreadRewindPrepareInput) {
      const runtime = runtimeFor(input.environmentId, input.cwd);
      const result = await runtime.prepareThreadRewind({
          skillRoots: await skillSnapshots.capture(runtime, automatedSkillSelection(input)),
        environmentId: input.environmentId,
        threadId: input.threadId,
        leaseId: input.leaseId,
        projectId: input.projectId,
        providerId: input.providerId,
        sourceProviderThreadId: input.sourceProviderThreadId,
        retainThroughProviderCheckpoint: input.retainThroughProviderCheckpoint,
        options: executionOptions({
          permissionMode: input.permissionMode,
          model: input.model,
          reasoningLevel: input.reasoningLevel,
        }),
        ...(input.bridgeLaunch ? { bridgeLaunch: await resolveLaunch(input.bridgeLaunch) } : {})
      });
      return { providerThreadId: result.providerThreadId };
    },
    async discardRewind(input: { leaseId: string; environmentId: string }) {
      const runtime = runtimes.get(input.environmentId);
      if (!runtime) return;
      await runtime.discardThreadRewind({ leaseId: input.leaseId });
    },
    async renameWork(input: { threadId: string; title: string }) {
      const runtime = runtimeForThread(input.threadId);
      await runtime.renameThread({ threadId: input.threadId, title: input.title });
    },
    async archiveWork(input: ThreadArchiveInput) {
      const runtime = runtimeFor(input.environmentId, input.cwd);
      await runtime.archiveThread({
        threadId: input.threadId,
        providerId: input.providerId,
        providerThreadId: input.providerThreadId,
        ...(input.bridgeLaunch ? { bridgeLaunch: await resolveLaunch(input.bridgeLaunch) } : {})
      });
    },
    async unarchiveWork(input: ThreadArchiveInput) {
      const runtime = runtimeFor(input.environmentId, input.cwd);
      await runtime.unarchiveThread({
        threadId: input.threadId,
        providerId: input.providerId,
        providerThreadId: input.providerThreadId,
        ...(input.bridgeLaunch ? { bridgeLaunch: await resolveLaunch(input.bridgeLaunch) } : {})
      });
    },
    async clearGoal(input: { threadId: string }) {
      const runtime = runtimeForThread(input.threadId);
      return runtime.clearThreadGoal({ threadId: input.threadId });
    },
    async retainThread(input) {
      if (input.retainUntilMs > Date.now()) retainUntilByThread.set(input.threadId, input.retainUntilMs);
      else retainUntilByThread.delete(input.threadId);
    },
    async reapIdleProviderSessions(args) {
      const reapedSessions = [];
      for (const [environmentId, runtime] of runtimes) {
        const result = await runtime.reapIdleProviderSessions({ ...args, isThreadHeld });
        for (const session of result.reapedSessions) {
          threadLocation.delete(session.threadId);
          remoteProxyByThread.delete(session.threadId);
          threadChain.release(session.threadId);
          reapedSessions.push(session);
        }
      }
      return { reapedSessions };
    },
    async refreshSkillCatalog() {
      const catalogHash = hashInjectedSkillCatalog(skillDataDir);
      for (const [environmentId, runtime] of [...runtimes.entries()]) {
        const meta = runtimeMeta.get(environmentId);
        if (!meta || meta.catalogHash === catalogHash) continue;
        if (environmentHasThreads(environmentId) || runtime.hasOpenBackgroundWork()) continue;
        await runtime.shutdown();
        await skillSnapshots.release(runtime);
        runtimes.delete(environmentId);
        runtimeMeta.delete(environmentId);
        environmentRuntimes.delete(environmentId);
      }
    },
    getRuntimeSnapshot() {
      const live = new Set([...runtimes.values()].flatMap(runtime => runtime.getLiveThreadIds()));
      return {
        threads: [...threadLocation].map(([threadId, location]) => ({
          threadId, status: live.has(threadId) || (submitsInFlight.get(threadId) ?? 0) > 0 ? 'active' as const : location.status
        })),
        loadedEnvironments: [...runtimes.keys()].filter(id => environmentRuntimes.has(id))
      };
    },
    listLoadedEnvironments() {
      return [...runtimes.keys()].filter(id => environmentRuntimes.has(id));
    },
    dispose() {
      if (disposeTask) return disposeTask;
      modelDiscovery.dispose();
      const shuttingDown = [...runtimes.values(), ...discoveryRuntimes];
      runtimes.clear();
      runtimeMeta.clear();
      environmentRuntimes.clear();
      threadLocation.clear();
      remoteProxyByThread.clear();
      threadChain.clear();
      disposeTask = Promise.allSettled(shuttingDown.map(runtime => runtime.shutdown()))
        .then(() => skillSnapshots.dispose()).catch(() => undefined);
      return disposeTask;
    }
  };
}
