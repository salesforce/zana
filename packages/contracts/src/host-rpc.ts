import { machineProjectPageSchema, machineProjectRegisterSchema, machineProjectSchema } from './machine-projects.js';
import { CliDiscoveryCommandSchema, CliDiscoveryResultSchema } from './cli-discovery.js';
import { CliTerminalStartCommandSchema, PersonaMcpServersWireSchema } from './cli-terminal.js';
import { z } from 'zod';
import { ProjectHistoryResultSchema } from './project-history.js';
import {
  FILE_RANGE_MAX_BYTES,
  discoveredWorkspacePropertiesSchema,
  environmentStatusSchema,
  gitHostPullRequestMergeMethodSchema,
  gitHostPullRequestSchema,
  provisioningTranscriptEntrySchema,
  workspaceDiffResponseSchema,
  workspaceDiffTargetSchema,
  rawDiffFileStatSchema,
  workspaceProvisionTypeSchema,
  workspaceStatusSchema
} from '@zana-ai/zcc-domain';
import { gitBranchNameSchema } from '@zana-ai/zcc-domain/git-checkout';
import {
  jsonValueSchema,
  availableModelSchema,
  clientTurnRequestIdSchema,
  dynamicToolSchema,
  FILE_LIST_LIMIT_MAX,
  FILE_LIST_QUERY_MAX_LENGTH,
  pendingInteractionResolutionSchema,
  promptInputSchema,
  reasoningLevelSchema,
  serviceTierSchema,
  settingsUpdateResultSchema,
  threadSettingsUpdateFieldsSchema
} from '@zana-ai/zcc-domain/thread-runtime';
import {
  providerCliInstallEventSchema,
  providerCliInstallRequestSchema,
  providerCliStatusResponseSchema
} from '@zana-ai/zcc-host-daemon-contract/local';
import {
  HOST_ARTIFACT_MAX_BYTES,
  hostListCommandsCommandSchema,
  commandListResultSchema,
  desktopBrowserCommandSchemas,
  desktopBrowserResultSchemas
} from '@zana-ai/zcc-host-daemon-contract';

/**
 * Bump when any enroll payload, daemon WS message, host-rpc command, or host
 * event envelope changes shape or meaning. Mismatch fails before dispatch.
 *
 * Strategy: grow this Host-RPC version. Do not cut the enrolled path over to
 * host-daemon-contract v132 (BB's session protocol) — that would rewrite
 * host-hub, events, join, and the WS session. Missing BB commands land here.
 *
 * 17: host FS mutations (write/mkdir/move/remove/browse/exist) and host-side
 * thread rewind / archive / rename / goal.clear.
 * 18: HostBridgeLaunch is digest+byteLength (no laptop artifactPath/dataDir);
 * remotes fetch packed dist/host.js from GET /internal/plugins/:id/host/:digest.
 * 19: host FS discovery (list_paths, read_path, file_metadata, pick_folder).
 * 20: optional terminal.start command (login shell -lc).
 * 31: BB-derived per-machine plugin host workers, cancellation and disposal.
 * 32: Reconcile active plugin generations on authenticated daemon reconnect.
 * 33: Optional nested filesystem boundary within a registered root.
 * 21: project-authorized native harness agent descriptor discovery.
 * 22: optional providerCheckpointId on thread.start/resume; permissionEscalation
 * and expectedTurnId on turn.submit. Additive: provider.health (older daemons
 * answer unknown_command; listing falls back to provider.status).
 * 23: thread.start / turn.submit input is PromptInput[] so command mentions
 * and attachments survive the host hop (BB-aligned).
 * 24: host.hello-ok after acceptHello so /status connected means HostHub
 * attached; peer_daemon.logs tails the remote join log after a silent wait.
 * 25: workspace.processes.list / workspace.processes.kill — confined cwd
 * process inspector for leftover servers.
 * 26: desktop.browser.* commands and desktop.browser.changed host event.
 * Conversation thread ids travel in the event payload, not envelope.threadId
 * (ZCC ids are not always UUIDs).
 * 27: bounded byte ranges on host.read_file for streaming video previews.
 * 28: preserve service tier on thread.resume and turn.submit.
 * 29: confined Git file operations and revision-checked host.remove_path.
 * 30: correlated, acknowledged host event batches with durable deduplication.
 */
// 34: bounded, symlink-free tree snapshots for recoverable Library mutations.
// 35: bounded read-only Git history on the original project owner.
// 36: terminal.start/resize/input require a native PTY on joined machines;
// portable prebuilds remain inside the updater-compatible join.mjs bundle.
// 37: host-local CLI launch discovery (version, roles, models).
// 38: enrolled CLI engine with per-session callback grants and host-owned binaries.
// 39: acknowledged heartbeats, two-phase readiness and runtime inventory on reconnect.
// 40: expiring preview declarations, bound to an acknowledged owner session.
// 41: provider-declared host environment passthrough on bridge launches.
// 42: plugin.host.call carries a server-realpath-confined projectRoot for
// project-bound host RPC (OBL-001); worker trusts it, never re-resolves it.
// 43: thread.background.stop stops one provider background task by item id.
// 44: host.environment.replace pushes plugin-contributed environment to a
// non-primary machine daemon (held in daemon memory only, never persisted).
// 45: provider-native capability discovery on the execution host.
// 46: canonical v2 peer forwarding and encrypted control, combined with host environment forwarding.
// 47: bounded directory inspection for remote project registration and availability.
// 48: durable machine project catalogue publication and bounded registration.
// 50: exact-name file listing and host-owned listing deadlines.
// 51: thread.retain holds a thread's live provider session out of the idle sweep until a timestamp;
// provider bridges route native tool calls through the host daemon's fail-closed
// tool/policy/decide relay (/internal/hosts/native-tool-policy). A pre-51 daemon answers
// that request as unsupported, so the bridge denies every tool; the bump makes it self-update.
// 52: machine-local encrypted environment settings and secret-free status.
// 53: restore an existing environment on a deferred thread start after a daemon restart.
// 54: provider.cli_discovery `roles` accepts an optional roleId so a launch resolves only the
// requested native role; the command schema is strict, so a pre-54 daemon would reject the key.
// 55: the host-daemon PtyManager gains insert/submit prompt-text ops (#861, control ops `term.insert`
// and `term.submit`). Main routes them only to sessions its own PtyManager owns; a newer desktop on an
// older daemon answers HOST_UNSUPPORTED for the unknown op instead of writing.
// 56: project text reads use a dedicated no-symlink command. Older hosts
// cannot safely serve these requests through the general file preview path.
// Scoped Harness skill discovery and Project operations.
// 57: reviewed commands require a server-issued timestamp to reject delayed deliveries after receipt eviction.
export const HOST_RPC_PROTOCOL_VERSION = 57;
export const HOST_HEARTBEAT_INTERVAL_MS = 5_000;
export const HOST_LEASE_TIMEOUT_MS = 30_000;
const ProtocolVersionSchema = z.literal(HOST_RPC_PROTOCOL_VERSION);

const UuidSchema = z.string().uuid();
const RequestIdSchema = z.string().min(1).max(128);
const HostNameSchema = z.string().min(1).max(200);
const PathSchema = z.string().min(1).max(4096);
const RelPathSchema = z.string().min(1).max(1024);

export const HostRpcCommandTypeSchema = z.enum([
  'preview.replace',
  'provider.status',
  'provider.cli_discovery',
  'provider.agent_descriptors',
  'provider.list_models',
  'provider.health',
  'environment.provision',
  'environment.provision.cancel',
  'environment.destroy',
  'thread.start',
  'thread.resize',
  'thread.input',
  'thread.stop',
  'thread.plan.cancel',
  'thread.background.stop',
  'thread.retain',
  'thread.settings.update',
  'thread.resume',
  'thread.rewind.prepare',
  'thread.rewind.discard',
  'thread.rename',
  'thread.archive',
  'thread.unarchive',
  'thread.goal.clear',
  'turn.submit',
  'plugin.host.call',
  'plugin.host.cancel',
  'plugin.host.dispose',
  'host.environment.replace',
  'host.environment.settings',
  'host.environment.save',
  'peer.forward',
  'peer.control',
  'terminal.start',
  'terminal.start_cli',
  'terminal.input',
  'terminal.resize',
  'terminal.stop',
  'host.list_commands',
  'host.mcp_catalogue',
  'host.list_files',
  'host.list_dir',
  'host.read_file',
  'host.harness_command',
  'host.harness_edit',
  'host.harness_transfer',
  'host.harness_skills',
  'host.read_project_text',
  'host.git_file',
  'host.git_history',
  'host.write_file',
  'host.mkdir',
  'host.move_path',
  'host.snapshot_path',
  'host.remove_path',
  'host.browse_directory',
  'host.paths_exist',
  'host.inspect_directories',
  'host.list_paths',
  'host.read_path',
  'host.file_metadata',
  'host.pick_folder',
  'host.list_branches',
  'workspace.status',
  'workspace.diff',
  'workspace.diffFiles',
  'workspace.diffPatch',
  'workspace.commit',
  'workspace.squash_merge',
  'workspace.pull_request',
  'workspace.pull_request_ready',
  'workspace.pull_request_draft',
  'workspace.pull_request_merge',
  'workspace.pull_request_create',
  'workspace.processes.list',
  'workspace.processes.kill',
  'project.clone',
  'project.clone_default_path',
  'project.catalogue.list',
  'project.catalogue.register',
  'codex.voice.transcribe',
  'codex.voice.status',
  'codex.inference.complete',
  'interactive.resolve',
  'provider.cli_status',
  'provider.cli_install',
  'host.install_global_skills',
  'host.global_skills_status',
  'peer_daemon.status',
  'peer_daemon.restart',
  'peer_daemon.install',
  'peer_daemon.logs',
  'peer_tunnel.open',
  'peer_tunnel.close',
  'desktop.browser.list_instances',
  'desktop.browser.list_tabs',
  'desktop.browser.create_tab',
  'desktop.browser.reveal_tab',
  'desktop.browser.close_tab',
  'desktop.browser.capture_tab',
  'desktop.browser.acquire_control',
  'desktop.browser.open_connection',
  'desktop.browser.release_control',
  'desktop.browser.list_import_sources',
  'desktop.browser.import_cookies'
]);
export type HostRpcCommandType = z.infer<typeof HostRpcCommandTypeSchema>;

export const workspaceContextSchema = z.object({
  workspacePath: PathSchema,
  workspaceProvisionType: workspaceProvisionTypeSchema
}).strict();
export type WorkspaceContext = z.infer<typeof workspaceContextSchema>;

export const ProviderStatusCommandSchema = z.object({
  type: z.literal('provider.status'),
  includeModelInventory: z.boolean().optional()
}).strict();

export const ProviderAgentDescriptorsCommandSchema = z.object({
  type: z.literal('provider.agent_descriptors'),
  cwd: PathSchema,
  profile: z.string().min(1).max(128),
  refresh: z.boolean()
}).strict();

const unmanagedCheckoutSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('existing'),
    name: gitBranchNameSchema
  }).strict(),
  z.object({
    kind: z.literal('new'),
    name: gitBranchNameSchema,
    baseBranch: gitBranchNameSchema
  }).strict()
]);

const provisionInitiatorSchema = z.object({
  threadId: UuidSchema,
  provisioningId: z.string().min(1)
}).strict();

const environmentProvisionBaseSchema = z.object({
  type: z.literal('environment.provision'),
  environmentId: UuidSchema,
  initiator: provisionInitiatorSchema.nullable().optional()
});

export const EnvironmentProvisionCommandSchema = z.discriminatedUnion('workspaceProvisionType', [
  environmentProvisionBaseSchema.extend({
    workspaceProvisionType: z.literal('unmanaged'),
    path: PathSchema,
    checkout: unmanagedCheckoutSchema.optional()
  }).strict(),
  environmentProvisionBaseSchema.extend({
    workspaceProvisionType: z.literal('managed-worktree'),
    sourcePath: PathSchema,
    targetPath: PathSchema,
    branchName: gitBranchNameSchema,
    baseBranch: gitBranchNameSchema.nullable(),
    setupTimeoutMs: z.number().int().positive()
  }).strict(),
  environmentProvisionBaseSchema.extend({
    workspaceProvisionType: z.literal('personal'),
    targetPath: PathSchema
  }).strict()
]);
export type EnvironmentProvisionCommand = z.infer<typeof EnvironmentProvisionCommandSchema>;

export const EnvironmentProvisionCancelCommandSchema = z.object({
  type: z.literal('environment.provision.cancel'),
  environmentId: UuidSchema
}).strict();

export const EnvironmentDestroyCommandSchema = workspaceContextSchema.extend({
  type: z.literal('environment.destroy'),
  environmentId: UuidSchema
}).strict();

const threadLaunchPersonaSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  baseProfile: z.string().min(1).optional(),
  model: z.string().optional(),
  permissionMode: z.enum(['default', 'acceptEdits', 'plan', 'bypassPermissions']).optional(),
  appendSystemPrompt: z.string().optional(),
  allowedTools: z.array(z.string()).optional(),
  deniedTools: z.array(z.string()).optional(),
  addDirs: z.array(z.string()).optional(),
  mcpServers: PersonaMcpServersWireSchema.optional(),
  initialPrompt: z.string().optional()
}).strict();

const threadLaunchRemoteSchema = z.object({
  host: z.string().min(1).max(200),
  user: z.string().min(1).max(200).optional(),
  remotePath: PathSchema.optional(),
  proxyJump: z.string().min(1).max(500).optional()
}).strict();

const threadLaunchCohortSchema = z.object({
  cohortId: z.string().min(1),
  teamId: z.string().min(1),
  teamName: z.string().min(1),
  role: z.enum(['orchestrator', 'worker']),
  slotLabel: z.string().max(120).optional(),
  slotId: z.string().max(120).optional()
}).strict();

export const HostBridgeLaunchSchema = z.object({
  pluginId: z.string().min(1),
  providerOptions: z.record(z.string().max(100), jsonValueSchema)
    .refine(value => new TextEncoder().encode(JSON.stringify(value)).byteLength <= 256 * 1024,
      'Provider bridge options exceed the size limit').optional(),
  envPassthrough: z.array(z.string().regex(/^[A-Z_][A-Z0-9_]*$/)).max(32).optional(),
  source: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('artifact'),
      digest: z.string().regex(/^[a-f0-9]{64}$/u),
      byteLength: z.number().int().positive().max(HOST_ARTIFACT_MAX_BYTES)
    }).strict(),
    z.object({
      kind: z.literal('daemon-bundled'),
      id: z.string().min(1)
    }).strict()
  ]),
  capabilities: z.object({
    supportsServiceTier: z.boolean(),
    permissionModes: z.array(z.string().min(1)).min(1),
    supportsThreadArchive: z.boolean(),
    supportsThreadRename: z.boolean(),
    fork: z.string().min(1)
  }).strict()
}).strict();
export type HostBridgeLaunch = z.infer<typeof HostBridgeLaunchSchema>;

export const ProviderListModelsCommandSchema = z.object({
  type: z.literal('provider.list_models'),
  providerId: z.string().min(1),
  bridgeLaunch: HostBridgeLaunchSchema,
  cwd: PathSchema.optional(),
  lazy: z.boolean().optional()
}).strict();
export type ProviderListModelsCommand = z.infer<typeof ProviderListModelsCommandSchema>;

export const ProviderHealthCommandSchema = z.object({
  type: z.literal('provider.health'),
  providerId: z.string().min(1),
  bridgeLaunch: HostBridgeLaunchSchema,
  cwd: PathSchema.optional()
}).strict();
export type ProviderHealthCommand = z.infer<typeof ProviderHealthCommandSchema>;

export const ThreadStartCommandSchema = z.object({
  type: z.literal('thread.start'),
  threadId: UuidSchema,
  environmentId: UuidSchema,
  projectId: z.string().min(1),
  providerId: z.string().min(1),
  input: z.array(promptInputSchema).default([]),
  cwd: PathSchema.optional(),
  /** Persisted workspace identity authorized by the server for a deferred start. */
  existingEnvironment: z.object({
    path: PathSchema,
    workspaceProvisionType: workspaceProvisionTypeSchema
  }).strict().optional(),
  title: z.string().max(200).optional(),
  extraArgs: z.array(z.string().max(4000)).max(64).optional(),
  harnessRouting: z.unknown().optional(),
  persona: threadLaunchPersonaSchema.optional(),
  headless: z.boolean().optional(),
  scheduled: z.boolean().optional(),
  /** Unattended run opts out of per-run config isolation and uses the user's interactive Claude config. */
  useUserConfig: z.boolean().optional(),
  /** MCP server names an isolated unattended run needs; the launch is refused when one is not carried over. */
  requiredMcps: z.array(z.string().min(1).max(128)).max(32).optional(),
  autoCloseOnFinish: z.boolean().optional(),
  inboxLevel: z.enum(['silent', 'quiet', 'loud']).optional(),
  autonomous: z.boolean().optional(),
  resumeSessionId: z.string().min(1).optional(),
  environment: z.enum(['local', 'sandbox', 'microvm']).optional(),
  sandboxDenyNetwork: z.boolean().optional(),
  microVmImage: z.string().max(200).optional(),
  microVmCpus: z.number().int().positive().max(32).optional(),
  microVmMemoryMib: z.number().int().positive().max(65536).optional(),
  remote: threadLaunchRemoteSchema.optional(),
  /**
   * Local harness, remote tools. When true the host must start the provider
   * CLI locally (no `ssh -t`) and deny native fs/shell tools in favor of
   * remote MCP / dynamic tools over the existing SSH ControlMaster path.
   */
  remoteToolProxy: z.boolean().optional(),
  reconnectTmuxId: UuidSchema.optional(),
  resume: z.boolean().optional(),
  cohort: threadLaunchCohortSchema.optional(),
  /** AgentRuntime provider bridge. Present on the Thread path; absent keeps PTY-shaped tests working. */
  bridgeLaunch: HostBridgeLaunchSchema.optional(),
  permissionMode: z.enum(['accept-edits', 'auto', 'full']).optional(),
  model: z.string().min(1).max(200).optional(),
  reasoningLevel: reasoningLevelSchema.optional(),
  serviceTier: serviceTierSchema.optional(),
  acpMode: z.string().min(1).max(200).optional(),
  claudeCodePermissionMode: z.literal('plan').optional(),
  providerOptions: z.record(z.string().max(100), z.unknown()).optional(),
  providerThreadId: z.string().min(1).optional(),
  /** Correlates turn/input/accepted with the server's client/turn/requested. */
  clientRequestId: clientTurnRequestIdSchema.optional(),
  /** Plugin-registered ACP tools attached via zcc for this session. */
  dynamicTools: z.array(dynamicToolSchema).max(128).optional(),
  instructions: z.string().max(100_000).optional(),
  providerCheckpointId: z.string().min(1).max(200).optional(),
  /** Main-authorized automated catalog selection. Absence keeps interactive behavior. */
  automatedSkillIds: z.array(z.string().min(1).max(256)).max(64).optional(),
  /** Main-authorized user/plugin skill names (allowlist entries matching no catalog id). Never renderer input. */
  allowedSkillNames: z.array(z.string().min(1).max(256)).max(64).optional()
}).strict();

export const ThreadResizeCommandSchema = z.object({
  type: z.literal('thread.resize'),
  threadId: UuidSchema,
  cols: z.number().int().min(20).max(300),
  rows: z.number().int().min(8).max(100)
}).strict();

export const ThreadInputCommandSchema = z.object({
  type: z.literal('thread.input'),
  threadId: UuidSchema,
  data: z.string().max(64 * 1024)
}).strict();

export const ThreadStopCommandSchema = z.object({
  type: z.literal('thread.stop'),
  threadId: UuidSchema
}).strict();

export const ThreadPlanCancelCommandSchema = z.object({
  type: z.literal('thread.plan.cancel'),
  threadId: UuidSchema,
  expectedTurnId: z.string().min(1).max(200)
}).strict();

export const ThreadBackgroundStopCommandSchema = z.object({
  type: z.literal('thread.background.stop'),
  threadId: UuidSchema,
  itemId: z.string().min(1).max(200)
}).strict();

/** `retainUntilMs` is an epoch-ms hold that self-expires; 0 clears the hold. */
export const ThreadRetainCommandSchema = z.object({
  type: z.literal('thread.retain'),
  threadId: UuidSchema,
  retainUntilMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
}).strict();

/**
 * Changes the permission policy of an existing thread without a prompt. Carries the FULL permission
 * option set (mode, scope, reviewer, escalation, sandbox, roots). Idempotent on (threadId, revision).
 * No protocol bump: an older host answers `unknown_command`, which the server treats as unsupported.
 */
export const ThreadSettingsUpdateCommandSchema = threadSettingsUpdateFieldsSchema.extend({
  type: z.literal('thread.settings.update'),
  threadId: UuidSchema,
  environmentId: UuidSchema,
  projectId: z.string().min(1),
  providerId: z.string().min(1),
  providerThreadId: z.string().min(1).max(200).optional()
}).strict();

export const ThreadResumeFieldsSchema = z.object({
  serviceTier: serviceTierSchema.optional(),
  projectId: z.string().min(1),
  providerId: z.string().min(1),
  providerThreadId: z.string().min(1),
  cwd: PathSchema.optional(),
  bridgeLaunch: HostBridgeLaunchSchema.optional(),
  permissionMode: z.enum(['accept-edits', 'auto', 'full']).optional(),
  model: z.string().min(1).max(200).optional(),
  reasoningLevel: reasoningLevelSchema.optional(),
  acpMode: z.string().min(1).max(200).optional(),
  claudeCodePermissionMode: z.literal('plan').optional(),
  providerOptions: z.record(z.string().max(100), z.unknown()).optional(),
  dynamicTools: z.array(dynamicToolSchema).max(128).optional(),
  instructions: z.string().max(100_000).optional(),
  /** Carries unattended-session admission to a restored provider session. */
  sessionKind: z.literal('automated').optional(),
  providerCheckpointId: z.string().min(1).max(200).optional(),
  automatedSkillIds: z.array(z.string().min(1).max(256)).max(64).optional(),
  /** Main-authorized user/plugin skill names (allowlist entries matching no catalog id). Never renderer input. */
  allowedSkillNames: z.array(z.string().min(1).max(256)).max(64).optional()
}).strict();
export type ThreadResumeFields = z.infer<typeof ThreadResumeFieldsSchema>;

export const TurnSubmitCommandSchema = z.object({
  serviceTier: serviceTierSchema.optional(),
  type: z.literal('turn.submit'),
  threadId: UuidSchema,
  environmentId: UuidSchema,
  input: z.array(promptInputSchema).min(1),
  mode: z.enum(['start', 'auto', 'steer', 'queue-if-active', 'steer-if-active']).optional(),
  resume: ThreadResumeFieldsSchema.optional(),
  model: z.string().min(1).max(200).optional(),
  reasoningLevel: reasoningLevelSchema.optional(),
  acpMode: z.string().min(1).max(200).optional(),
  claudeCodePermissionMode: z.literal('plan').optional(),
  providerOptions: z.record(z.string().max(100), z.unknown()).optional(),
  clientRequestId: clientTurnRequestIdSchema.optional(),
  permissionEscalation: z.enum(['ask', 'deny']).optional(),
  expectedTurnId: z.string().min(1).max(200).optional()
}).strict();

export const ThreadResumeCommandSchema = ThreadResumeFieldsSchema.extend({
  type: z.literal('thread.resume'),
  threadId: UuidSchema,
  environmentId: UuidSchema,
  /**
   * Strict resume: the provider must natively reload its own session or the
   * command fails. The result reports `nativeLoaded`; absent means false.
   */
  requireNativeLoad: z.literal(true).optional()
}).strict();

export const ThreadRewindPrepareCommandSchema = z.object({
  type: z.literal('thread.rewind.prepare'),
  threadId: UuidSchema,
  environmentId: UuidSchema,
  leaseId: z.string().min(1).max(128),
  projectId: z.string().min(1),
  providerId: z.string().min(1),
  sourceProviderThreadId: z.string().min(1).max(200),
  retainThroughProviderCheckpoint: z.string().min(1).max(400),
  cwd: PathSchema.optional(),
  bridgeLaunch: HostBridgeLaunchSchema.optional(),
  permissionMode: z.enum(['accept-edits', 'auto', 'full']).optional(),
  model: z.string().min(1).max(200).optional(),
  reasoningLevel: reasoningLevelSchema.optional(),
  automatedSkillIds: z.array(z.string().min(1).max(256)).max(64).optional(),
  /** Main-authorized user/plugin skill names (allowlist entries matching no catalog id). Never renderer input. */
  allowedSkillNames: z.array(z.string().min(1).max(256)).max(64).optional()
}).strict();

export const ThreadRewindDiscardCommandSchema = z.object({
  type: z.literal('thread.rewind.discard'),
  threadId: UuidSchema,
  environmentId: UuidSchema,
  leaseId: z.string().min(1).max(128)
}).strict();

export const ThreadRenameCommandSchema = z.object({
  type: z.literal('thread.rename'),
  threadId: UuidSchema,
  environmentId: UuidSchema,
  title: z.string().min(1).max(200)
}).strict();

export const ThreadArchiveCommandSchema = z.object({
  type: z.literal('thread.archive'),
  threadId: UuidSchema,
  environmentId: UuidSchema,
  providerId: z.string().min(1),
  providerThreadId: z.string().min(1),
  cwd: PathSchema.optional(),
  bridgeLaunch: HostBridgeLaunchSchema.optional()
}).strict();

export const ThreadUnarchiveCommandSchema = z.object({
  type: z.literal('thread.unarchive'),
  threadId: UuidSchema,
  environmentId: UuidSchema,
  providerId: z.string().min(1),
  providerThreadId: z.string().min(1),
  cwd: PathSchema.optional(),
  bridgeLaunch: HostBridgeLaunchSchema.optional()
}).strict();

export const ThreadGoalClearCommandSchema = z.object({
  type: z.literal('thread.goal.clear'),
  threadId: UuidSchema,
  environmentId: UuidSchema
}).strict();

export const TerminalStartCommandSchema = z.object({
  type: z.literal('terminal.start'),
  sessionId: UuidSchema,
  root: PathSchema,
  cwd: PathSchema.optional(),
  cols: z.number().int().min(20).max(300).optional(),
  rows: z.number().int().min(8).max(100).optional(),
  command: z.string().max(10_000).optional()
}).strict();

export const TerminalInputCommandSchema = z.object({
  type: z.literal('terminal.input'),
  sessionId: UuidSchema,
  data: z.string().max(64 * 1024)
}).strict();

export const TerminalResizeCommandSchema = z.object({
  type: z.literal('terminal.resize'),
  sessionId: UuidSchema,
  cols: z.number().int().min(20).max(300),
  rows: z.number().int().min(8).max(100)
}).strict();

export const TerminalStopCommandSchema = z.object({
  type: z.literal('terminal.stop'),
  sessionId: UuidSchema
}).strict();

export const HostListFilesCommandSchema = z.object({
  type: z.literal('host.list_files'),
  roots: z.array(PathSchema).min(1).max(64)
}).strict();

/** Empty relPath lists the authorized root itself. */
export const HostListDirCommandSchema = z.object({
  type: z.literal('host.list_dir'),
  root: PathSchema,
  boundaryPath: PathSchema.optional(),
  relPath: z.string().max(1024)
}).strict();

export const PROJECT_TEXT_MAX_BYTES = 32 * 1024;

// The server supplies a registered checkout, which can itself live below a dot
// directory. Keep credential stores and VCS internals off limits even when a
// descendant is registered. Project-relative paths are checked separately.
const protectedStore = /(?:^|\/)\.(?:ssh|aws|gnupg|kube|azure|oci|sf|sfdx|password-store|secrets|credentials|git|hg|svn|env(?:\.[^/]*)?)(?:\/|$)/i;
const protectedConfig = /(?:^|\/)(?:\.config\/(?:gh|gcloud|op|rclone|glab-cli|doctl|heroku)|\.local\/share\/(?:keyrings|opencode)|\.(?:codex|claude)\/sessions)(?:\/|$)/i;
const configRoot = /(?:^|\/)\.(?:config|docker|codex|claude|cursor|zcc|zcc-dev|zcc-machines|cc-center)$/i;

export function isProtectedHarnessRoot(root: string): boolean {
  return protectedStore.test(root) || protectedConfig.test(root) || configRoot.test(root);
}

const forbiddenProjectName = /(?:secret|credential|password|passwd|private[-_]?key|access[-_]?token|api[-_]?key|service[-_]?account|(?:^|[._-])(?:auth|tokens?|oauth|keychain|wallet|keystore|env|id_rsa|id_ed25519|ssh|netrc|npmrc|kubeconfig)(?:[._-]|$)|^(?:node_modules|vendor|dist|build|keys|certs|private)$|\.(?:pem|key|p12|pfx|jks|kdbx|crt|der|cer)(?:\.|$))/i;
const projectTextName = /^(?:README|LICENSE|NOTICE|Dockerfile|Makefile|[\s\S]+\.(?:md|mdx|txt|rst|adoc|csv|tsv|[cm]?[jt]sx?|jsonc?|ya?ml|toml|xml|html?|css|s[ac]ss|less|vue|svelte|swift|go|rs|pyi?|rb|java|kt|kts|scala|[ch](?:pp|xx)?|cc|cs|php|sql|sh|bash|zsh|ps1|graphql|proto|cls|trigger|apex|agent))$/i;

// These names are common in source code. Only lift the name restriction for
// ordinary code modules, never configuration, key material or dotfiles.
const ordinaryModule = /^(?:auth|tokens?|oauth|env)(?:\.(?:spec|test))?$/i;
const moduleDirectory = /^(?:auth|oauth|tokens?)$/i;
const sourceExtension = /\.(?:[cm]?[jt]sx?|swift|go|rs|pyi?|rb|java|kt|kts|scala|[ch](?:pp|xx)?|cc|cs|php|vue|svelte|cls|trigger|apex)$/i;

export const ProjectTextRelativePathSchema = RelPathSchema.refine(path => {
  const parts = path.split('/');
  const source = sourceExtension.test(path);
  return parts.length <= 32 && !/[\\:\x00-\x1f\x7f]/u.test(path)
    && parts.every((part, index) => {
      if (!part || part.startsWith('.') || part !== part.trim()) return false;
      if (!forbiddenProjectName.test(part.normalize('NFKC'))) return true;
      if (!source) return false;
      return index === parts.length - 1
        ? ordinaryModule.test(part.slice(0, part.lastIndexOf('.')))
        : moduleDirectory.test(part);
    })
    && projectTextName.test(parts[parts.length - 1]!);
}, 'Expected a visible source or documentation path');

export const HarnessSkillQuerySchema=z.strictObject({id:z.string().regex(/^[a-f0-9]{32}$/).optional(),resource:z.string().min(1).max(512).optional(),query:z.string().max(120).optional(),offset:z.int().min(0).max(262144).optional()});
export const ReviewedCommandInputSchema=z.strictObject({
 operationId: z.uuid(),
 // Keep shell input visible and single-line. No control,
 // invisible formatting, bidi overrides, unpaired surrogates or non-ASCII spaces.
 command: z.string().min(1).max(800).refine(s =>
   s.trim() === s && !/[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]|[^\S ]/u.test(s)
 ),
 cwd:z.string().max(240).regex(/^(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*$/).optional(),timeoutMs:z.int().min(100).max(90000).optional()
});
export const HostHarnessCommandCommandSchema=z.strictObject({type:z.literal('host.harness_command'),issuedAt:z.int().nonnegative(),root:PathSchema,threadId:z.string().min(1).max(256),request:z.union([ReviewedCommandInputSchema,z.strictObject({operationId:z.uuid(),control:z.enum(['stop','status'])})])});
export const HostHarnessCommandResultSchema=z.strictObject({state:z.enum(['running','unknown','complete','stopped','timeout','missing']),exitCode:z.int().nullable().optional(),signal:z.string().max(32).nullable().optional(),stdout:z.string().max(65536).optional(),stderr:z.string().max(65536).optional(),truncated:z.boolean().optional()});
const EditText=z.string().max(32768).refine(v=>Buffer.byteLength(v)<=32768&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff]/u.test(v));
export const ProjectEditSchema=z.discriminatedUnion('operation',[
 z.strictObject({operation:z.literal('create'),content:EditText}),
 z.strictObject({operation:z.literal('replace'),revision:z.string().regex(/^[a-f0-9]{64}$/),content:EditText}),
 z.strictObject({operation:z.literal('edit'),revision:z.string().regex(/^[a-f0-9]{64}$/),before:EditText.refine(s=>!!s),after:EditText})
]);
export const ProjectEditRequestSchema=z.strictObject({operationId:z.uuid(),path:ProjectTextRelativePathSchema,change:ProjectEditSchema});
export const HostHarnessEditCommandSchema=z.strictObject({type:z.literal('host.harness_edit'),root:PathSchema,request:ProjectEditRequestSchema});
export const HostHarnessEditResultSchema=z.strictObject({revision:z.string().regex(/^[a-f0-9]{64}$/),bytes:z.int().min(0).max(32768)});
export const TransferPathSchema=z.string().max(200).refine(p=>ProjectTextRelativePathSchema.safeParse(p+'.txt').success&&/\.(?:md|txt|csv|json|tsv|png|jpe?g|webp|pdf|bin)$/i.test(p));
export const HostHarnessTransferCommandSchema=z.strictObject({type:z.literal('host.harness_transfer'),root:PathSchema,transferId:z.uuid(),path:TransferPathSchema,sha256:z.string().regex(/^[a-f0-9]{64}$/),bytes:z.int().min(0).max(4194304),offset:z.int().min(0).max(4194304),chunk:z.string().max(90000),operation:z.enum(['append','commit','cancel'])});
export const HostHarnessTransferResultSchema=z.strictObject({bytes:z.int().min(0).max(4194304),complete:z.boolean()});
export const HostHarnessSkillsCommandSchema=z.strictObject({type:z.literal('host.harness_skills'),root:PathSchema,query:HarnessSkillQuerySchema});
const harnessSkill=z.object({id:z.string().length(32),name:z.string().max(96),version:z.string().length(32),origin:z.string().max(160)});
export const HarnessSkillsResultSchema=z.union([
 harnessSkill.extend({content:z.string().max(8192),nextOffset:z.int().nullable()}),
 z.object({rows:z.array(harnessSkill.extend({description:z.string().max(240)})).max(20),nextOffset:z.int().nullable(),truncated:z.boolean().optional()})
]);

export const ProjectTextRangeSchema=z.strictObject({
 offset:z.int().min(0).max(2097152),maxBytes:z.int().min(4).max(PROJECT_TEXT_MAX_BYTES).optional(),
 revision:z.string().regex(/^[a-f0-9]{64}$/).optional()
}).refine(r=>r.offset===0||!!r.revision,'Use the revision from the first page');
export const HostReadProjectTextCommandSchema = z.object({
  type: z.literal('host.read_project_text'),range:ProjectTextRangeSchema.optional(),
  root: PathSchema,
  relPath: ProjectTextRelativePathSchema
}).strict();

export const HostReadFileCommandSchema = z.object({
  type: z.literal('host.read_file'),
  root: PathSchema,
  relPath: RelPathSchema,
  byteRange: z.object({
    offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    length: z.number().int().min(0).max(FILE_RANGE_MAX_BYTES)
  }).strict().optional()
}).strict();

export const HostWriteFileCommandSchema = z.object({
  type: z.literal('host.write_file'),
  path: PathSchema,
  boundaryPath: PathSchema.optional(),
  rootPath: PathSchema.optional(),
  content: z.string(),
  contentEncoding: z.enum(['utf8', 'base64']),
  createParents: z.boolean(),
  expectedSha256: z.string().nullable().optional(),
  mode: z.number().int().min(0).max(0o777).optional()
}).strict();

export const HostMkdirCommandSchema = z.object({
  type: z.literal('host.mkdir'),
  path: PathSchema,
  boundaryPath: PathSchema.optional(),
  rootPath: PathSchema.optional(),
  recursive: z.boolean()
}).strict();

export const HostMovePathCommandSchema = z.object({
  type: z.literal('host.move_path'),
  sourcePath: PathSchema,
  destinationPath: PathSchema,
  boundaryPath: PathSchema.optional(),
  rootPath: PathSchema.optional()
}).strict();

export const HostSnapshotPathCommandSchema = z.object({
  type: z.literal('host.snapshot_path'),
  path: PathSchema,
  rootPath: PathSchema,
  boundaryPath: PathSchema
}).strict();

export const HostTreeEntrySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('dir'), relPath: z.string().max(4096) }).strict(),
  z.object({ kind: z.literal('file'), relPath: z.string().max(4096), sizeBytes: z.number().int().min(0).max(25 * 1024 * 1024), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict()
]);
export const HostSnapshotPathResultSchema = z.object({ entries: z.array(HostTreeEntrySchema).max(1000).nullable() }).strict();
export type HostTreeEntry = z.infer<typeof HostTreeEntrySchema>;
export type HostSnapshotPathResult = z.infer<typeof HostSnapshotPathResultSchema>;

export const HostRemovePathCommandSchema = z.object({
  type: z.literal('host.remove_path'),
  path: PathSchema,
  boundaryPath: PathSchema.optional(),
  rootPath: PathSchema.optional(),
  recursive: z.boolean(),
  expectedSha256: z.string().regex(/^[a-f0-9]{64}$/).optional()
}).strict();

export const HostBrowseDirectoryCommandSchema = z.object({
  type: z.literal('host.browse_directory'),
  path: PathSchema.optional()
}).strict();

export const HostPathsExistCommandSchema = z.object({
  type: z.literal('host.paths_exist'),
  paths: z.array(PathSchema).min(1).max(200)
}).strict();

export const HostInspectDirectoriesCommandSchema = z.object({
  type: z.literal('host.inspect_directories'),
  paths: z.array(PathSchema).min(1).max(100)
}).strict();

export const HostListPathsCommandSchema = z.object({
  type: z.literal('host.list_paths'),
  path: PathSchema,
  query: z.string().max(FILE_LIST_QUERY_MAX_LENGTH).optional(),
  exactName: z.string().min(1).max(FILE_LIST_QUERY_MAX_LENGTH).optional(),
  timeoutMs: z.number().int().positive().max(5000).optional(),
  limit: z.number().int().positive().max(FILE_LIST_LIMIT_MAX),
  includeFiles: z.boolean(),
  includeDirectories: z.boolean()
}).strict().refine((command) => command.includeFiles || command.includeDirectories, {
  message: 'At least one path kind must be included'
});

export const HostReadPathCommandSchema = z.object({
  type: z.literal('host.read_path'),
  path: PathSchema,
  boundaryPath: PathSchema.optional(),
  rootPath: PathSchema.optional()
}).strict();

export const HostFileMetadataCommandSchema = z.object({
  type: z.literal('host.file_metadata'),
  path: PathSchema,
  boundaryPath: PathSchema.optional(),
  rootPath: PathSchema.optional()
}).strict();

export const HostPickFolderCommandSchema = z.object({
  type: z.literal('host.pick_folder')
}).strict();

export const HostListBranchesCommandSchema = workspaceContextSchema.extend({
  type: z.literal('host.list_branches'),
  query: z.string().max(200).optional(),
  limit: z.number().int().positive().max(500).optional()
}).strict();

export const WorkspaceStatusCommandSchema = workspaceContextSchema.extend({
  type: z.literal('workspace.status'),
  mergeBaseBranch: gitBranchNameSchema.optional(),
  maxUntrackedLineStatFiles: z.number().int().positive().optional(),
  maxUntrackedLineStatBytes: z.number().int().positive().optional()
}).strict();

export const WorkspaceDiffCommandSchema = workspaceContextSchema.extend({
  type: z.literal('workspace.diff'),
  target: workspaceDiffTargetSchema,
  maxDiffBytes: z.number().int().positive().optional(),
  maxFileListBytes: z.number().int().positive().optional(),
  maxUntrackedFiles: z.number().int().positive().optional()
}).strict();

export const WorkspaceDiffFilesCommandSchema = workspaceContextSchema.extend({
  type: z.literal('workspace.diffFiles'),
  target: workspaceDiffTargetSchema,
  maxFiles: z.number().int().positive().optional()
}).strict();

export const WorkspaceDiffPatchCommandSchema = workspaceContextSchema.extend({
  type: z.literal('workspace.diffPatch'),
  target: workspaceDiffTargetSchema,
  paths: z.array(z.string().min(1)).min(1).max(64),
  maxBytesPerFile: z.number().int().positive().optional()
}).strict();

export const WorkspaceCommitCommandSchema = workspaceContextSchema.extend({
  type: z.literal('workspace.commit'),
  message: z.string().min(1).max(2000),
  noVerify: z.boolean().optional()
}).strict();

export const WorkspaceSquashMergeCommandSchema = workspaceContextSchema.extend({
  type: z.literal('workspace.squash_merge'),
  targetBranch: gitBranchNameSchema,
  message: z.string().min(1).max(2000)
}).strict();

export const WorkspacePullRequestCommandSchema = workspaceContextSchema.extend({
  type: z.literal('workspace.pull_request')
}).strict();

export const WorkspacePullRequestReadyCommandSchema = workspaceContextSchema.extend({
  type: z.literal('workspace.pull_request_ready')
}).strict();

export const WorkspacePullRequestDraftCommandSchema = workspaceContextSchema.extend({
  type: z.literal('workspace.pull_request_draft')
}).strict();

export const WorkspacePullRequestMergeCommandSchema = workspaceContextSchema.extend({
  type: z.literal('workspace.pull_request_merge'),
  method: gitHostPullRequestMergeMethodSchema
}).strict();

export const WorkspacePullRequestCreateCommandSchema = workspaceContextSchema.extend({
  type: z.literal('workspace.pull_request_create'),
  title: z.string().min(1).max(200).optional(),
  body: z.string().max(4000).optional(),
  base: gitBranchNameSchema.optional(),
  draft: z.boolean().optional()
}).strict();

const workspaceProcessPidSchema = z.number().int().positive();

export const WorkspaceProcessesListCommandSchema = workspaceContextSchema.extend({
  type: z.literal('workspace.processes.list')
}).strict();

export const WorkspaceProcessesKillCommandSchema = workspaceContextSchema.extend({
  type: z.literal('workspace.processes.kill'),
  pids: z.array(workspaceProcessPidSchema).min(1).max(200)
}).strict();

export const ProjectCloneCommandSchema = z.object({
  type: z.literal('project.clone'),
  remoteUrl: z.string().min(1).max(2048),
  projectSlug: z.string().min(1).max(120),
  targetPath: PathSchema.optional()
}).strict();

export const ProjectCatalogueListCommandSchema = z.object({
  type: z.literal('project.catalogue.list'), offset: z.number().int().min(0).max(999).default(0),
  limit: z.number().int().min(1).max(100).default(100)
}).strict();
export const ProjectCatalogueRegisterCommandSchema = z.object({
  type: z.literal('project.catalogue.register'), projects: z.array(machineProjectRegisterSchema).min(1).max(100)
}).strict();

export const ProjectCloneDefaultPathCommandSchema = z.object({
  type: z.literal('project.clone_default_path'),
  projectSlug: z.string().min(1).max(120)
}).strict();

export const CodexVoiceTranscribeCommandSchema = z.object({
  type: z.literal('codex.voice.transcribe'),
  model: z.string().min(1).max(120),
  audioBase64: z.string().min(1),
  mimeType: z.string().min(1).max(200),
  filename: z.string().min(1).max(200),
  prompt: z.string().max(4000).nullable(),
  timeoutMs: z.number().int().positive().max(60_000)
}).strict();
export type CodexVoiceTranscribeCommand = z.infer<typeof CodexVoiceTranscribeCommandSchema>;

export const CodexVoiceStatusCommandSchema = z.object({
  type: z.literal('codex.voice.status')
}).strict();
export type CodexVoiceStatusCommand = z.infer<typeof CodexVoiceStatusCommandSchema>;

export const CodexInferenceCompleteCommandSchema = z.object({
  type: z.literal('codex.inference.complete'),
  model: z.string().min(1).max(120),
  reasoningEffort: z.literal('none'),
  prompt: z.string().min(1),
  outputSchema: z.record(z.string(), z.unknown()),
  timeoutMs: z.number().int().positive().max(120_000)
}).strict();
export type CodexInferenceCompleteCommand = z.infer<typeof CodexInferenceCompleteCommandSchema>;

export const InteractiveResolveCommandSchema = z.object({
  type: z.literal('interactive.resolve'),
  threadId: UuidSchema,
  interactionId: z.string().min(1).max(128),
  providerId: z.string().min(1).max(200),
  providerThreadId: z.string().min(1).max(200),
  providerRequestId: z.string().min(1).max(200),
  resolution: pendingInteractionResolutionSchema
}).strict();
export type InteractiveResolveCommand = z.infer<typeof InteractiveResolveCommandSchema>;

export const ProviderCliStatusCommandSchema = z.object({
  type: z.literal('provider.cli_status')
}).strict();
export type ProviderCliStatusCommand = z.infer<typeof ProviderCliStatusCommandSchema>;

export const ProviderCliInstallCommandSchema = providerCliInstallRequestSchema.extend({
  type: z.literal('provider.cli_install')
}).strict();
export type ProviderCliInstallCommand = z.infer<typeof ProviderCliInstallCommandSchema>;

const GlobalSkillNameSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

export const HostInstallGlobalSkillsCommandSchema = z.object({
  type: z.literal('host.install_global_skills'),
  skills: z.array(z.object({
    name: GlobalSkillNameSchema,
    content: z.string().min(1).max(256 * 1024)
  }).strict()).min(1).max(16)
}).strict();
export type HostInstallGlobalSkillsCommand = z.infer<typeof HostInstallGlobalSkillsCommandSchema>;

export const HostGlobalSkillsStatusCommandSchema = z.object({
  type: z.literal('host.global_skills_status'),
  names: z.array(GlobalSkillNameSchema).min(1).max(16)
}).strict();
export type HostGlobalSkillsStatusCommand = z.infer<typeof HostGlobalSkillsStatusCommandSchema>;

const PeerDaemonRemoteSchema = z.object({
  host: z.string().min(1).max(256),
  user: z.string().min(1).max(256).optional(),
  proxyJump: z.string().min(1).max(256).optional()
}).strict();

export const PeerDaemonStatusCommandSchema = z.object({
  type: z.literal('peer_daemon.status'),
  remote: PeerDaemonRemoteSchema,
  serverHost: z.string().min(1).max(256)
}).strict();
export type PeerDaemonStatusCommand = z.infer<typeof PeerDaemonStatusCommandSchema>;

export const PeerDaemonRestartCommandSchema = z.object({
  type: z.literal('peer_daemon.restart'),
  remote: PeerDaemonRemoteSchema,
  serverHost: z.string().min(1).max(256)
}).strict();
export type PeerDaemonRestartCommand = z.infer<typeof PeerDaemonRestartCommandSchema>;

export const PeerDaemonInstallCommandSchema = z.union([z.object({
  type: z.literal('peer_daemon.install'),
  remote: PeerDaemonRemoteSchema,
  joinCode: z.string().min(1).max(200),
  hostId: UuidSchema,
  serverUrl: z.string().url().max(512),
  artifactPath: PathSchema,
  sshTunnel: z.object({
    localPort: z.number().int().min(1).max(65535),
    remotePort: z.number().int().min(1).max(65535)
  }).strict().optional(),
  /** Repair of a known host: replace its prior enrollment for this one join only. */
  replaceEnrollment: z.boolean().optional()
}).strict(), z.object({
  type: z.literal('peer_daemon.install'),
  remote: PeerDaemonRemoteSchema,
  connect: z.object({
    accountUrl: z.string().url().max(2048),
    serverId: UuidSchema,
    code: z.string().regex(/^(?:[A-F0-9]{4}-){7}[A-F0-9]{4}$/)
  }).strict()
}).strict()]);
export type PeerDaemonInstallCommand = z.infer<typeof PeerDaemonInstallCommandSchema>;

export const PeerDaemonLogsCommandSchema = z.object({
  type: z.literal('peer_daemon.logs'),
  remote: PeerDaemonRemoteSchema,
  serverHost: z.string().min(1).max(256)
}).strict();
export type PeerDaemonLogsCommand = z.infer<typeof PeerDaemonLogsCommandSchema>;

/** Reopen a primary-owned SSH reverse tunnel for an already installed machine. */
export const PeerTunnelOpenCommandSchema = z.object({
  type: z.literal('peer_tunnel.open'),
  remote: PeerDaemonRemoteSchema,
  localPort: z.number().int().min(1).max(65535),
  remotePort: z.number().int().min(1).max(65535)
}).strict();
export type PeerTunnelOpenCommand = z.infer<typeof PeerTunnelOpenCommandSchema>;

/** Close the primary-owned SSH reverse tunnel for a removed machine, whatever its ports. */
export const PeerTunnelCloseCommandSchema = z.object({
  type: z.literal('peer_tunnel.close'),
  remote: PeerDaemonRemoteSchema
}).strict();
export type PeerTunnelCloseCommand = z.infer<typeof PeerTunnelCloseCommandSchema>;

export const HostGitFileCommandSchema = z.discriminatedUnion('operation', [
  z.object({ type: z.literal('host.git_file'), operation: z.literal('head'), root: PathSchema, path: PathSchema }).strict(),
  z.object({ type: z.literal('host.git_file'), operation: z.literal('discard'), root: PathSchema, path: PathSchema, expectedSha256: z.string().regex(/^[a-f0-9]{64}$/).nullable() }).strict()
]);
const HostGitFileResultSchema = z.object({ ok: z.boolean(), content: z.string().optional(), binary: z.boolean().optional(), notInHead: z.boolean().optional(), message: z.string().optional() }).strict();

const pluginHostIdentity = {
  pluginId: z.string().min(1).max(200), generation: z.string().min(1).max(200)
};
export const PluginHostCallCommandSchema = z.object({
  type: z.literal('plugin.host.call'), ...pluginHostIdentity,
  artifact: z.object({ digest: z.string().regex(/^[a-f0-9]{64}$/), byteLength: z.number().int().positive().max(HOST_ARTIFACT_MAX_BYTES) }).strict(),
  callId: z.string().min(1).max(200), method: z.string().min(1).max(200), input: jsonValueSchema,
  timeoutMs: z.number().int().positive().max(300_000),
  contributedEnv: z.array(z.object({ name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), value: z.union([z.string(), z.object({ serverPath: z.string().startsWith('/') }).strict()]) }).strict()).max(128).optional(),
  /** Server-realpath-confined project root for a project-bound call. Never re-resolved by the daemon/worker. */
  projectRoot: PathSchema.optional()
}).strict();
export const PluginHostCancelCommandSchema = z.object({ type: z.literal('plugin.host.cancel'), ...pluginHostIdentity, callId: z.string().min(1).max(200) }).strict();
export const PluginHostDisposeCommandSchema = z.object({ type: z.literal('plugin.host.dispose'), ...pluginHostIdentity }).strict();

/**
 * Environment variable names a plugin (or the server) may never place in a
 * daemon's process environment: they redirect execution, library loading,
 * configuration lookup, network routing, trust roots or the daemon's own
 * identity. Compared case-insensitively.
 */
const FORBIDDEN_HOST_ENVIRONMENT_NAMES = new Set([
  'PATH', 'HOME', 'USERPROFILE', 'SHELL', 'USER', 'LOGNAME', 'TMPDIR', 'TEMP', 'TMP', 'IFS', 'BASH_ENV', 'ENV',
  'ZDOTDIR', 'PROMPT_COMMAND', 'EDITOR', 'VISUAL', 'PAGER', 'XDG_CONFIG_HOME',
  'PYTHONPATH', 'PYTHONHOME', 'PYTHONSTARTUP', 'PERL5LIB', 'PERL5OPT', 'RUBYLIB', 'RUBYOPT', 'JAVA_TOOL_OPTIONS',
  '_JAVA_OPTIONS', 'GIT_EXEC_PATH', 'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_ASKPASS', 'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_PARAMETERS', 'GIT_PAGER', 'GIT_EDITOR',
  'GIT_SEQUENCE_EDITOR', 'GIT_PROXY_COMMAND', 'GIT_EXTERNAL_DIFF', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_TEMPLATE_DIR',
  'GH_CONFIG_DIR', 'SSH_ASKPASS', 'SSH_AUTH_SOCK', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'CURL_CA_BUNDLE',
  'REQUESTS_CA_BUNDLE'
]);
const FORBIDDEN_HOST_ENVIRONMENT_PREFIXES = ['LD_', 'DYLD_', 'NODE_', 'ELECTRON_', 'ZCC_', 'BB_', 'NPM_CONFIG_'];
const FORBIDDEN_HOST_ENVIRONMENT_SUFFIXES = ['_PROXY'];
export function isForbiddenHostEnvironmentName(name: string): boolean {
  const upper = name.toUpperCase();
  return FORBIDDEN_HOST_ENVIRONMENT_NAMES.has(upper)
    || FORBIDDEN_HOST_ENVIRONMENT_PREFIXES.some((prefix) => upper.startsWith(prefix))
    || FORBIDDEN_HOST_ENVIRONMENT_SUFFIXES.some((suffix) => upper.endsWith(suffix));
}
/**
 * The only git settings a forwarded `GIT_CONFIG_KEY_<n>` may name: credential helpers, URL rewrites and
 * the commit identity. Anything else (`core.sshCommand`, `core.fsmonitor`, `alias.*`, ...) could change
 * what git runs on the machine. This narrows a vocabulary; it is not a sandbox for a full-trust plugin.
 */
const FORWARDED_GIT_CONFIG_KEY = /^(?:credential(?:\.\S+)?\.helper|url\.\S+\.(?:insteadof|pushinsteadof)|user\.(?:name|email))$/i;
const FORWARDED_GIT_CONFIG_KEY_NAME = /^GIT_CONFIG_KEY_\d+$/i;
const FORWARDED_GIT_CONFIG_COUNT_MAX = 16;
function isAcceptedHostEnvironmentValue(name: string, value: string): boolean {
  if (FORWARDED_GIT_CONFIG_KEY_NAME.test(name)) return FORWARDED_GIT_CONFIG_KEY.test(value);
  if (name.toUpperCase() === 'GIT_CONFIG_COUNT') {
    return /^\d{1,2}$/.test(value) && Number(value) <= FORWARDED_GIT_CONFIG_COUNT_MAX;
  }
  return true;
}
export const HOST_ENVIRONMENT_MAX_ENTRIES = 128;
export const HOST_ENVIRONMENT_MAX_VALUE_LENGTH = 8192;
const HostEnvironmentNameSchema = z.string().min(1).max(128).regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
  .refine((name) => !isForbiddenHostEnvironmentName(name), { message: 'forbidden environment variable name' });
export const HostEnvironmentEntrySchema = z.object({
  name: HostEnvironmentNameSchema,
  value: z.string().max(HOST_ENVIRONMENT_MAX_VALUE_LENGTH).refine((value) => !value.includes('\u0000'), { message: 'NUL is not allowed' }),
  /** Entries sharing a group are applied atomically: all or none. */
  group: z.string().min(1).max(128).optional(),
  /** Names that must resolve in the machine's effective environment for this entry to apply. */
  requires: z.array(z.string().min(1).max(128).regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).max(8).optional()
}).strict().refine((entry) => isAcceptedHostEnvironmentValue(entry.name, entry.value), {
  message: 'value is not allowed for this environment variable',
  path: ['value']
});
export type HostEnvironmentEntry = z.infer<typeof HostEnvironmentEntrySchema>;
export const HostEnvironmentReplaceCommandSchema = z.object({
  type: z.literal('host.environment.replace'),
  entries: z.array(HostEnvironmentEntrySchema).max(HOST_ENVIRONMENT_MAX_ENTRIES)
}).strict();
export type HostEnvironmentReplaceCommand = z.infer<typeof HostEnvironmentReplaceCommandSchema>;
/** Names only: the result never echoes a value. */
export const HostEnvironmentReplaceResultSchema = z.object({
  applied: z.array(z.string().max(128)).max(HOST_ENVIRONMENT_MAX_ENTRIES),
  skipped: z.array(z.string().max(128)).max(HOST_ENVIRONMENT_MAX_ENTRIES)
}).strict();
export type HostEnvironmentReplaceResult = z.infer<typeof HostEnvironmentReplaceResultSchema>;

/** Owner-managed values stay on the selected machine; reads never return values. */
export const MachineEnvironmentNameSchema = HostEnvironmentEntrySchema.shape.name
  .refine((name) => /^[A-Z_][A-Z0-9_]*$/.test(name), { message: 'Use uppercase environment variable names' });
export const MachineEnvironmentSaveSchema = z.object({
  name: MachineEnvironmentNameSchema,
  value: HostEnvironmentEntrySchema.shape.value.nullable(),
  expectedRevision: z.string().min(1).max(64),
}).strict().refine((entry) => entry.value === null || HostEnvironmentEntrySchema.safeParse({ name: entry.name, value: entry.value }).success, { message: 'Value is not allowed for this variable' });
export const MachineEnvironmentSettingsSchema = z.object({
  revision: z.string().min(1).max(64),
  variables: z.array(z.object({
    name: MachineEnvironmentNameSchema,
    overriddenByEnvironment: z.boolean(),
  }).strip()).max(HOST_ENVIRONMENT_MAX_ENTRIES),
}).strip();
export type MachineEnvironmentSettings = z.infer<typeof MachineEnvironmentSettingsSchema>;
export type MachineEnvironmentSave = z.infer<typeof MachineEnvironmentSaveSchema>;
const MachineEnvironmentSettingsCommandSchema = z.object({ type: z.literal('host.environment.settings') }).strict();
const MachineEnvironmentSaveCommandSchema = MachineEnvironmentSaveSchema.safeExtend({ type: z.literal('host.environment.save') }).strict();

export const PeerRequestEnvelopeSchema = z.object({
  protocolVersion: z.literal(2),
  pairId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/),
  senderId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/),
  recipientId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/),
  pluginId: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  scope: z.string().min(1).max(1024).refine(value => new TextEncoder().encode(value).byteLength <= 1024 && !/[\u0000-\u001f\u007f\ud800-\udfff]/u.test(value)),
  route: z.string().regex(/^\/api\/v1\/peer\/[a-z][a-z0-9-]{0,63}\/[a-z][a-z0-9-]{0,63}$/),
  httpMethod: z.literal('POST'),
  payloadHash: z.string().regex(/^[a-f0-9]{64}$/),
  signature: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  nonce: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
  issuedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  epoch: z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
}).strict().refine(value => value.senderId !== value.recipientId && value.route.split('/')[4] === value.pluginId);

export const PeerForwardCommandSchema = PeerRequestEnvelopeSchema.safeExtend({
  type: z.literal('peer.forward'),
  method: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  body: z.string().max(8 * 1024 * 1024),
  timeoutMs: z.number().int().min(1).max(30_000)
}).strict().refine(value => value.route === `/api/v1/peer/${value.pluginId}/${value.method}`);

export const PEER_CONTROL_ROUTE = '/api/v1/peer-control';
export const PEER_CONTROL_MAX_BYTES = 64 * 1024;
const PeerControlIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
export const PeerControlPacketSchema = z.object({
  version: z.literal(1), senderId: PeerControlIdSchema, recipientId: PeerControlIdSchema,
  senderHostId: UuidSchema, recipientHostId: UuidSchema,
  route: z.literal(PEER_CONTROL_ROUTE), nonce: z.string().regex(/^[a-f0-9]{48}$/),
  issuedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  sealed: z.string().min(43).max(PEER_CONTROL_MAX_BYTES).regex(/^[A-Za-z0-9_-]+$/)
}).strict().refine(value => value.senderId !== value.recipientId);
export const PeerControlCommandSchema = z.object({
  type: z.literal('peer.control'), packet: PeerControlPacketSchema,
  timeoutMs: z.number().int().min(1).max(15_000)
}).strict();
export type PeerControlPacket = z.infer<typeof PeerControlPacketSchema>;

export const PreviewReplaceCommandSchema = z.object({ type: z.literal('preview.replace'), epoch: z.string().uuid(), generation: z.number().int().nonnegative(), targets: z.array(z.object({ port: z.number().int().min(1024).max(65535), expiresAt: z.number().int() }).strict()).max(32) }).strict();

/**
 * Host MCP catalogue: names, source and availability only. Commands, args, env,
 * headers, oauth/auth and urls never cross this boundary. The command carries
 * no path or project id; project-scope servers are resolved by main (p2-ipc).
 */
export const HostMcpCatalogueCommandSchema = z.object({ type: z.literal('host.mcp_catalogue') }).strict();
export const HostMcpCatalogueEntrySchema = z.object({
  key: z.string().min(1).max(512),
  source: z.enum(['user', 'project', 'plugin', 'extension']),
  available: z.boolean(),
  reason: z.enum(['credentials-stripped', 'not-carried']).optional()
}).strict();
export const HostMcpCatalogueResultSchema = z.object({
  entries: z.array(HostMcpCatalogueEntrySchema).max(256),
  notes: z.array(z.string().max(300)).max(64)
}).strict();
export type HostMcpCatalogueEntry = z.infer<typeof HostMcpCatalogueEntrySchema>;
export type HostMcpCatalogueResult = z.infer<typeof HostMcpCatalogueResultSchema>;

export const HostRpcCommandSchema = z.union([
  hostListCommandsCommandSchema,
  HostMcpCatalogueCommandSchema,
  PreviewReplaceCommandSchema,
  z.object({ type: z.literal('host.git_history'), root: PathSchema, limit: z.number().int().min(1).max(100) }).strict(),
  PluginHostCallCommandSchema, PluginHostCancelCommandSchema, PluginHostDisposeCommandSchema,
  HostEnvironmentReplaceCommandSchema,
  MachineEnvironmentSettingsCommandSchema, MachineEnvironmentSaveCommandSchema,
  PeerForwardCommandSchema, PeerControlCommandSchema,
  HostGitFileCommandSchema,
  ProviderStatusCommandSchema,
  CliDiscoveryCommandSchema,
  ProviderAgentDescriptorsCommandSchema,
  ProviderListModelsCommandSchema,
  ProviderHealthCommandSchema,
  EnvironmentProvisionCommandSchema,
  EnvironmentProvisionCancelCommandSchema,
  EnvironmentDestroyCommandSchema,
  ThreadStartCommandSchema,
  ThreadResizeCommandSchema,
  ThreadInputCommandSchema,
  ThreadStopCommandSchema,
  ThreadPlanCancelCommandSchema,
  ThreadBackgroundStopCommandSchema,
  ThreadRetainCommandSchema,
  ThreadSettingsUpdateCommandSchema,
  ThreadResumeCommandSchema,
  ThreadRewindPrepareCommandSchema,
  ThreadRewindDiscardCommandSchema,
  ThreadRenameCommandSchema,
  ThreadArchiveCommandSchema,
  ThreadUnarchiveCommandSchema,
  ThreadGoalClearCommandSchema,
  TurnSubmitCommandSchema,
  TerminalStartCommandSchema,
  CliTerminalStartCommandSchema,
  TerminalInputCommandSchema,
  TerminalResizeCommandSchema,
  TerminalStopCommandSchema,
  HostListFilesCommandSchema,
  HostListDirCommandSchema,
  HostReadFileCommandSchema,
  HostHarnessCommandCommandSchema,
  HostHarnessEditCommandSchema,
  HostHarnessTransferCommandSchema,
  HostHarnessSkillsCommandSchema,
  HostReadProjectTextCommandSchema,
  HostWriteFileCommandSchema,
  HostMkdirCommandSchema,
  HostMovePathCommandSchema,
  HostSnapshotPathCommandSchema,
  HostRemovePathCommandSchema,
  HostBrowseDirectoryCommandSchema,
  HostInspectDirectoriesCommandSchema,
  HostPathsExistCommandSchema,
  HostListPathsCommandSchema,
  HostReadPathCommandSchema,
  HostFileMetadataCommandSchema,
  HostPickFolderCommandSchema,
  HostListBranchesCommandSchema,
  WorkspaceStatusCommandSchema,
  WorkspaceDiffCommandSchema,
  WorkspaceDiffFilesCommandSchema,
  WorkspaceDiffPatchCommandSchema,
  WorkspaceCommitCommandSchema,
  WorkspaceSquashMergeCommandSchema,
  WorkspacePullRequestCommandSchema,
  WorkspacePullRequestReadyCommandSchema,
  WorkspacePullRequestDraftCommandSchema,
  WorkspacePullRequestMergeCommandSchema,
  WorkspacePullRequestCreateCommandSchema,
  WorkspaceProcessesListCommandSchema,
  WorkspaceProcessesKillCommandSchema,
  ProjectCloneCommandSchema,
  ProjectCloneDefaultPathCommandSchema,
  ProjectCatalogueListCommandSchema,
  ProjectCatalogueRegisterCommandSchema,
  CodexVoiceTranscribeCommandSchema,
  CodexVoiceStatusCommandSchema,
  CodexInferenceCompleteCommandSchema,
  InteractiveResolveCommandSchema,
  ProviderCliStatusCommandSchema,
  ProviderCliInstallCommandSchema,
  HostInstallGlobalSkillsCommandSchema,
  HostGlobalSkillsStatusCommandSchema,
  PeerDaemonStatusCommandSchema,
  PeerDaemonRestartCommandSchema,
  PeerDaemonInstallCommandSchema,
  PeerDaemonLogsCommandSchema,
  PeerTunnelOpenCommandSchema,
  PeerTunnelCloseCommandSchema,
  desktopBrowserCommandSchemas['desktop.browser.list_instances'],
  desktopBrowserCommandSchemas['desktop.browser.list_tabs'],
  desktopBrowserCommandSchemas['desktop.browser.create_tab'],
  desktopBrowserCommandSchemas['desktop.browser.reveal_tab'],
  desktopBrowserCommandSchemas['desktop.browser.close_tab'],
  desktopBrowserCommandSchemas['desktop.browser.capture_tab'],
  desktopBrowserCommandSchemas['desktop.browser.acquire_control'],
  desktopBrowserCommandSchemas['desktop.browser.open_connection'],
  desktopBrowserCommandSchemas['desktop.browser.release_control'],
  desktopBrowserCommandSchemas['desktop.browser.list_import_sources'],
  desktopBrowserCommandSchemas['desktop.browser.import_cookies']
]);
export type HostRpcCommand = z.infer<typeof HostRpcCommandSchema>;

const ProviderStatusEntrySchema = z.object({
  family: z.string().min(1),
  label: z.string().min(1),
  binary: z.string().min(1),
  enabled: z.boolean(),
  alwaysEnabled: z.boolean(),
  installed: z.boolean(),
  version: z.string().optional(),
  normalizedVersion: z.string().optional(),
  engine: z.enum(['grok']).optional(),
  installHint: z.string().min(1),
  defaultProfileId: z.string().optional(),
  agentDefaultEligible: z.boolean().optional()
}).strict();

export const ProviderStatusResultSchema = z.object({
  providers: z.array(ProviderStatusEntrySchema),
  modelInventories: z.array(z.object({
    family: z.string().min(1).max(128),
    models: z.array(z.string().min(1).max(512)).max(10_000)
  }).strict()).max(32).optional(),
  extraInstalledAgents: z.array(z.object({
    providerId: z.string().min(1),
    installed: z.boolean()
  }).strict()).optional()
}).strict();
export type ProviderStatusResult = z.infer<typeof ProviderStatusResultSchema>;

export const ProviderAgentDescriptorsResultSchema = z.union([
  z.object({
    status: z.literal('success'),
    descriptors: z.array(z.object({
      id: z.string().min(1).max(256),
      label: z.string().min(1).max(256),
      directLaunchAllowed: z.boolean(),
      mode: z.enum(['primary', 'subagent', 'all']).optional(),
      hidden: z.boolean().optional()
    }).passthrough())
  }).strict(),
  z.object({
    status: z.literal('failure'),
    reason: z.string().min(1).max(128).optional(),
    agentId: z.string().min(1).max(256).optional()
  }).strict()
]);
export type ProviderAgentDescriptorsResult = z.infer<typeof ProviderAgentDescriptorsResultSchema>;

export const ProviderListModelsResultSchema = z.object({
  models: z.array(availableModelSchema),
  selectedOnlyModels: z.array(availableModelSchema),
  detail: z.literal('basic').optional(),
  acpMode: z.object({
    currentValue: z.string().optional(),
    options: z.array(z.object({ value: z.string(), name: z.string().optional() }))
  }).optional()
}).strict();
export type ProviderListModelsResult = z.infer<typeof ProviderListModelsResultSchema>;

export const ProviderHealthResultSchema = z.discriminatedUnion('supported', [
  z.object({ supported: z.literal(false) }).passthrough(),
  z.object({
    supported: z.literal(true),
    health: z.object({
      status: z.enum([
        'ready',
        'not_installed',
        'unauthenticated',
        'expired',
        'unsupported_version',
        'unknown'
      ])
    }).passthrough()
  }).passthrough()
]);
export type ProviderHealthResult = z.infer<typeof ProviderHealthResultSchema>;

export const EnvironmentProvisionResultSchema = discoveredWorkspacePropertiesSchema.extend({
  environmentId: UuidSchema,
  transcript: z.array(provisioningTranscriptEntrySchema)
}).strict();
export type EnvironmentProvisionResult = z.infer<typeof EnvironmentProvisionResultSchema>;

export const EnvironmentProvisionCancelResultSchema = z.object({
  environmentId: UuidSchema,
  cancelled: z.literal(true)
}).strict();

export const EnvironmentDestroyResultSchema = z.object({
  environmentId: UuidSchema,
  destroyed: z.literal(true)
}).strict();

export const ThreadStartResultSchema = z.object({
  threadId: UuidSchema,
  started: z.literal(true),
  providerThreadId: z.string().min(1).optional(),
  /** Provider-reported per-session restore support; absent means unknown (treat as not restorable). */
  sessionRestorable: z.boolean().optional()
}).strict();
export type ThreadStartResult = z.infer<typeof ThreadStartResultSchema>;

export const ThreadResizeResultSchema = z.object({
  threadId: UuidSchema,
  resized: z.literal(true)
}).strict();
export type ThreadResizeResult = z.infer<typeof ThreadResizeResultSchema>;

export const ThreadInputResultSchema = z.object({
  threadId: UuidSchema,
  accepted: z.literal(true)
}).strict();
export type ThreadInputResult = z.infer<typeof ThreadInputResultSchema>;

export const ThreadStopResultSchema = z.object({
  threadId: UuidSchema,
  stopped: z.literal(true)
}).strict();
export type ThreadStopResult = z.infer<typeof ThreadStopResultSchema>;

export const ThreadPlanCancelResultSchema = z.object({
  threadId: UuidSchema,
  cancelled: z.boolean()
}).strict();
export type ThreadPlanCancelResult = z.infer<typeof ThreadPlanCancelResultSchema>;

export const ThreadBackgroundStopResultSchema = z.object({
  threadId: UuidSchema,
  stopped: z.boolean()
}).strict();
export type ThreadBackgroundStopResult = z.infer<typeof ThreadBackgroundStopResultSchema>;

export const ThreadRetainResultSchema = z.object({
  threadId: UuidSchema,
  retainUntilMs: z.number().int().min(0)
}).strict();
export type ThreadRetainResult = z.infer<typeof ThreadRetainResultSchema>;

export const ThreadSettingsUpdateResultSchema = settingsUpdateResultSchema;
export type ThreadSettingsUpdateResult = z.infer<typeof ThreadSettingsUpdateResultSchema>;

export const TurnSubmitResultSchema = z.object({
  threadId: UuidSchema,
  accepted: z.literal(true)
}).strict();
export type TurnSubmitResult = z.infer<typeof TurnSubmitResultSchema>;

export const ThreadResumeResultSchema = z.object({
  threadId: UuidSchema,
  resumed: z.literal(true),
  providerThreadId: z.string().min(1).optional(),
  /** Set when the command carried requireNativeLoad; true only on a confirmed native load. */
  nativeLoaded: z.boolean().optional()
}).strict();
export type ThreadResumeResult = z.infer<typeof ThreadResumeResultSchema>;

export const ThreadRewindPrepareResultSchema = z.object({
  threadId: UuidSchema,
  prepared: z.literal(true),
  providerThreadId: z.string().min(1)
}).strict();
export type ThreadRewindPrepareResult = z.infer<typeof ThreadRewindPrepareResultSchema>;

export const ThreadRewindDiscardResultSchema = z.object({
  leaseId: z.string().min(1),
  discarded: z.literal(true)
}).strict();
export type ThreadRewindDiscardResult = z.infer<typeof ThreadRewindDiscardResultSchema>;

export const ThreadRenameResultSchema = z.object({
  threadId: UuidSchema,
  renamed: z.literal(true)
}).strict();
export type ThreadRenameResult = z.infer<typeof ThreadRenameResultSchema>;

export const ThreadArchiveResultSchema = z.object({
  threadId: UuidSchema,
  archived: z.literal(true)
}).strict();
export type ThreadArchiveResult = z.infer<typeof ThreadArchiveResultSchema>;

export const ThreadUnarchiveResultSchema = z.object({
  threadId: UuidSchema,
  unarchived: z.literal(true)
}).strict();
export type ThreadUnarchiveResult = z.infer<typeof ThreadUnarchiveResultSchema>;

export const ThreadGoalClearResultSchema = z.object({
  threadId: UuidSchema,
  cleared: z.boolean()
}).strict();
export type ThreadGoalClearResult = z.infer<typeof ThreadGoalClearResultSchema>;

export const TerminalStartResultSchema = z.object({
  sessionId: UuidSchema,
  started: z.literal(true),
  pid: z.number().int().optional()
}).strict();
export type TerminalStartResult = z.infer<typeof TerminalStartResultSchema>;

export const TerminalInputResultSchema = z.object({
  sessionId: UuidSchema,
  accepted: z.literal(true)
}).strict();
export type TerminalInputResult = z.infer<typeof TerminalInputResultSchema>;

export const TerminalResizeResultSchema = z.object({
  sessionId: UuidSchema,
  resized: z.literal(true)
}).strict();
export type TerminalResizeResult = z.infer<typeof TerminalResizeResultSchema>;

export const TerminalStopResultSchema = z.object({
  sessionId: UuidSchema,
  stopped: z.literal(true)
}).strict();
export type TerminalStopResult = z.infer<typeof TerminalStopResultSchema>;

export const HostListedFileSchema = z.object({
  root: PathSchema,
  relPath: RelPathSchema,
  bytes: z.number().int().nonnegative(),
  kind: z.enum(['file', 'dir'])
}).strict();
export type HostListedFile = z.infer<typeof HostListedFileSchema>;

export const HostListFilesResultSchema = z.object({
  files: z.array(HostListedFileSchema)
}).strict();
export type HostListFilesResult = z.infer<typeof HostListFilesResultSchema>;

export const HostDirEntrySchema = z.object({
  name: z.string().min(1).max(512),
  kind: z.enum(['file', 'dir']),
  path: PathSchema
}).strict();
export type HostDirEntry = z.infer<typeof HostDirEntrySchema>;

export const HostListDirResultSchema = z.object({
  entries: z.array(HostDirEntrySchema)
}).strict();
export type HostListDirResult = z.infer<typeof HostListDirResultSchema>;

export const HostReadProjectTextResultSchema = z.object({
  range:z.strictObject({revision:z.string().regex(/^[a-f0-9]{64}$/),offset:z.int().nonnegative(),bytes:z.int().min(0).max(PROJECT_TEXT_MAX_BYTES),totalBytes:z.int().min(0).max(2097152),nextOffset:z.int().nonnegative().nullable(),complete:z.boolean()}).optional(),
  content: z.string().max(PROJECT_TEXT_MAX_BYTES).refine(text =>
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff]/u.test(text)
    && new TextEncoder().encode(text).byteLength <= PROJECT_TEXT_MAX_BYTES)
}).strict();
export type HostReadProjectTextResult = z.infer<typeof HostReadProjectTextResultSchema>;

export const HostReadFileResultSchema = z.object({
  content: z.string(),
  encoding: z.enum(['utf8', 'base64']),
  totalBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional()
}).strict();
export type HostReadFileResult = z.infer<typeof HostReadFileResultSchema>;

export const HostWriteFileResultSchema = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('written'),
    sha256: z.string().min(1),
    sizeBytes: z.number().int().nonnegative()
  }).strict(),
  z.object({
    outcome: z.literal('conflict'),
    currentSha256: z.string().nullable()
  }).strict()
]);
export type HostWriteFileResult = z.infer<typeof HostWriteFileResultSchema>;

export const HostPathMutationResultSchema = z.object({
  ok: z.literal(true)
}).strict();
export type HostPathMutationResult = z.infer<typeof HostPathMutationResultSchema>;

export const HostBrowseDirectoryEntrySchema = z.object({
  kind: z.enum(['file', 'directory']),
  name: z.string().min(1).max(512),
  path: PathSchema
}).strict();
export type HostBrowseDirectoryEntry = z.infer<typeof HostBrowseDirectoryEntrySchema>;

export const HostBrowseDirectoryResultSchema = z.object({
  directory: PathSchema,
  parent: PathSchema.nullable(),
  entries: z.array(HostBrowseDirectoryEntrySchema)
}).strict();
export type HostBrowseDirectoryResult = z.infer<typeof HostBrowseDirectoryResultSchema>;

export const HostPathsExistResultSchema = z.object({
  existence: z.record(z.string(), z.boolean())
}).strict();
export type HostPathsExistResult = z.infer<typeof HostPathsExistResultSchema>;

export const HostInspectDirectoriesResultSchema = z.object({
  directories: z.array(z.object({
    requestedPath: PathSchema,
    path: PathSchema.nullable(),
    status: z.enum(['ready', 'missing', 'inaccessible', 'not-directory'])
  }).strict()).max(100)
}).strict();
export type HostInspectDirectoriesResult = z.infer<typeof HostInspectDirectoriesResultSchema>;

export const HostPathEntryKindSchema = z.enum(['file', 'directory']);
export type HostPathEntryKind = z.infer<typeof HostPathEntryKindSchema>;

export const HostPathEntrySchema = z.object({
  kind: HostPathEntryKindSchema,
  path: z.string(),
  name: z.string(),
  score: z.number(),
  positions: z.array(z.number().int().nonnegative())
}).strict();
export type HostPathEntry = z.infer<typeof HostPathEntrySchema>;

export const HostListPathsResultSchema = z.object({
  paths: z.array(HostPathEntrySchema),
  truncated: z.boolean()
}).strict();
export type HostListPathsResult = z.infer<typeof HostListPathsResultSchema>;

export const HostReadPathResultSchema = z.object({
  path: z.string(),
  content: z.string(),
  contentEncoding: z.enum(['base64', 'utf8']),
  mimeType: z.string().optional(),
  sizeBytes: z.number().int().nonnegative(),
  modifiedAtMs: z.number().nonnegative().optional(),
  sha256: z.string()
}).strict();
export type HostReadPathResult = z.infer<typeof HostReadPathResultSchema>;

export const HostFileMetadataResultSchema = z.object({
  path: z.string(),
  modifiedAtMs: z.number().nonnegative(),
  sizeBytes: z.number().int().nonnegative()
}).strict();
export type HostFileMetadataResult = z.infer<typeof HostFileMetadataResultSchema>;

export const HostPickFolderResultSchema = z.object({
  path: z.string().nullable()
}).strict();
export type HostPickFolderResult = z.infer<typeof HostPickFolderResultSchema>;

export const HostListBranchesResultSchema = z.object({
  branches: z.array(z.string().min(1)),
  truncated: z.boolean()
}).strict();

export const WorkspaceStatusResultSchema = workspaceStatusSchema;
export const WorkspaceDiffResultSchema = workspaceDiffResponseSchema;
export const WorkspaceDiffFilesResultSchema = z.object({
  files: z.array(rawDiffFileStatSchema),
  shortstat: z.string(),
  mergeBaseRef: z.string().nullable(),
  truncated: z.boolean()
}).strict();
export const WorkspaceDiffPatchResultSchema = z.object({
  patches: z.array(z.object({
    path: z.string().min(1),
    patch: z.string(),
    truncated: z.boolean()
  }).strict())
}).strict();
export const WorkspaceCommitResultSchema = z.object({
  commitSha: z.string().min(1),
  commitSubject: z.string().min(1)
}).strict();
export const WorkspaceSquashMergeResultSchema = z.object({
  merged: z.boolean(),
  commitSha: z.string().min(1),
  commitSubject: z.string().min(1)
}).strict();
export const WorkspacePullRequestResultSchema = z.object({
  pullRequest: gitHostPullRequestSchema.nullable()
}).strict();
export const WorkspacePullRequestActionResultSchema = z.object({
  ok: z.literal(true),
  message: z.string().min(1)
}).strict();

export const workspaceProcessRowSchema = z.object({
  pid: z.number().int().positive(),
  cwd: PathSchema,
  command: z.string().max(200)
}).strict();
export type WorkspaceProcessRow = z.infer<typeof workspaceProcessRowSchema>;

export const WorkspaceProcessesListResultSchema = z.object({
  processes: z.array(workspaceProcessRowSchema),
  truncated: z.boolean(),
  supported: z.boolean()
}).strict();
export type WorkspaceProcessesListResult = z.infer<typeof WorkspaceProcessesListResultSchema>;

export const WorkspaceProcessesKillResultSchema = z.object({
  killed: z.array(workspaceProcessRowSchema)
}).strict();
export type WorkspaceProcessesKillResult = z.infer<typeof WorkspaceProcessesKillResultSchema>;

export const ProjectCloneResultSchema = z.object({
  path: PathSchema,
  gitRemoteUrl: z.string().nullable()
}).strict();
export const ProjectCloneDefaultPathResultSchema = z.object({
  path: PathSchema
}).strict();
export const CodexVoiceTranscribeResultSchema = z.object({
  model: z.string().min(1),
  text: z.string()
}).strict();
export type CodexVoiceTranscribeResult = z.infer<typeof CodexVoiceTranscribeResultSchema>;
export const CodexVoiceStatusResultSchema = z.object({
  state: z.enum(['ready', 'unverified', 'missing'])
}).strict();
export type CodexVoiceStatusResult = z.infer<typeof CodexVoiceStatusResultSchema>;

export const CodexInferenceCompleteResultSchema = z.object({
  model: z.string().min(1),
  value: z.record(z.string(), z.unknown())
}).strict();
export type CodexInferenceCompleteResult = z.infer<typeof CodexInferenceCompleteResultSchema>;

export const InteractiveResolveResultSchema = z.object({
  interactionId: z.string().min(1),
  delivered: z.literal(true)
}).strict();
export type InteractiveResolveResult = z.infer<typeof InteractiveResolveResultSchema>;

export const ProviderCliStatusResultSchema = providerCliStatusResponseSchema;
export type ProviderCliStatusResult = z.infer<typeof ProviderCliStatusResultSchema>;

export const ProviderCliInstallResultSchema = z.object({
  events: z.array(providerCliInstallEventSchema)
}).strict();
export type ProviderCliInstallResult = z.infer<typeof ProviderCliInstallResultSchema>;

export const HostInstallGlobalSkillsResultSchema = z.object({
  installations: z.array(z.object({
    name: z.string().min(1),
    path: PathSchema
  }).strict())
}).strict();
export type HostInstallGlobalSkillsResult = z.infer<typeof HostInstallGlobalSkillsResultSchema>;

export const HostGlobalSkillsStatusResultSchema = z.object({
  entries: z.array(z.object({
    name: z.string().min(1),
    path: PathSchema,
    installed: z.boolean(),
    hash: z.string().nullable()
  }).strict())
}).strict();
export type HostGlobalSkillsStatusResult = z.infer<typeof HostGlobalSkillsStatusResultSchema>;

export const PeerDaemonStatusResultSchema = z.object({
  state: z.enum(['connected', 'disconnected', 'not_installed']),
  message: z.string().min(1).optional(),
  hostId: UuidSchema.optional()
}).strict();
export type PeerDaemonStatusResult = z.infer<typeof PeerDaemonStatusResultSchema>;

export const PeerDaemonRestartResultSchema = z.object({
  ok: z.literal(true),
  log: z.string()
}).strict();
export type PeerDaemonRestartResult = z.infer<typeof PeerDaemonRestartResultSchema>;

export const PeerDaemonInstallResultSchema = z.object({
  ok: z.literal(true),
  log: z.string()
}).strict();
export type PeerDaemonInstallResult = z.infer<typeof PeerDaemonInstallResultSchema>;

export const PeerDaemonLogsResultSchema = z.object({
  log: z.string()
}).strict();
export type PeerDaemonLogsResult = z.infer<typeof PeerDaemonLogsResultSchema>;

export const PeerTunnelOpenResultSchema = z.object({ ok: z.literal(true) }).strict();
export type PeerTunnelOpenResult = z.infer<typeof PeerTunnelOpenResultSchema>;

export const PeerTunnelCloseResultSchema = z.object({ ok: z.literal(true), closed: z.boolean() }).strict();
export type PeerTunnelCloseResult = z.infer<typeof PeerTunnelCloseResultSchema>;

export type {
  ProviderCliInstallActionKind,
  ProviderCliInstallEvent,
  ProviderCliKey,
  ProviderCliStatus,
  ProviderCliStatusResponse
} from '@zana-ai/zcc-host-daemon-contract/local';

export const HostRpcResultSchemaByType = {
  'preview.replace': z.object({ state: z.string(), unavailablePorts: z.array(z.number().int()).max(32), message: z.string().max(200).optional() }).strict(),
  'provider.status': ProviderStatusResultSchema,
  'provider.cli_discovery': CliDiscoveryResultSchema,
  'provider.agent_descriptors': ProviderAgentDescriptorsResultSchema,
  'provider.list_models': ProviderListModelsResultSchema,
  'provider.health': ProviderHealthResultSchema,
  'environment.provision': EnvironmentProvisionResultSchema,
  'environment.provision.cancel': EnvironmentProvisionCancelResultSchema,
  'environment.destroy': EnvironmentDestroyResultSchema,
  'thread.start': ThreadStartResultSchema,
  'thread.resize': ThreadResizeResultSchema,
  'thread.input': ThreadInputResultSchema,
  'thread.stop': ThreadStopResultSchema,
  'thread.plan.cancel': ThreadPlanCancelResultSchema,
  'thread.background.stop': ThreadBackgroundStopResultSchema,
  'thread.retain': ThreadRetainResultSchema,
  'thread.settings.update': ThreadSettingsUpdateResultSchema,
  'thread.resume': ThreadResumeResultSchema,
  'thread.rewind.prepare': ThreadRewindPrepareResultSchema,
  'thread.rewind.discard': ThreadRewindDiscardResultSchema,
  'thread.rename': ThreadRenameResultSchema,
  'thread.archive': ThreadArchiveResultSchema,
  'thread.unarchive': ThreadUnarchiveResultSchema,
  'thread.goal.clear': ThreadGoalClearResultSchema,
  'turn.submit': TurnSubmitResultSchema,
  'plugin.host.call': z.object({ output: jsonValueSchema }).strict(),
  'plugin.host.cancel': z.object({ cancelled: z.boolean() }).strict(),
  'plugin.host.dispose': z.object({ disposed: z.boolean() }).strict(),
  'host.environment.replace': HostEnvironmentReplaceResultSchema,
  'host.environment.settings': MachineEnvironmentSettingsSchema,
  'host.environment.save': MachineEnvironmentSettingsSchema,
  'peer.forward': z.object({ status: z.number().int().min(100).max(599), body: z.string().max(8 * 1024 * 1024) }).strict(),
  'peer.control': z.object({ status: z.number().int().min(100).max(599), body: z.string().max(PEER_CONTROL_MAX_BYTES) }).strict(),
  'terminal.start': TerminalStartResultSchema,
  'terminal.start_cli': TerminalStartResultSchema,
  'terminal.input': TerminalInputResultSchema,
  'terminal.resize': TerminalResizeResultSchema,
  'terminal.stop': TerminalStopResultSchema,
  'host.list_commands': commandListResultSchema,
  'host.mcp_catalogue': HostMcpCatalogueResultSchema,
  'host.list_files': HostListFilesResultSchema,
  'host.list_dir': HostListDirResultSchema,
  'host.git_file': HostGitFileResultSchema,
  'host.git_history': ProjectHistoryResultSchema,
  'host.read_file': HostReadFileResultSchema,
  'host.harness_command': HostHarnessCommandResultSchema,
  'host.harness_edit': HostHarnessEditResultSchema,
  'host.harness_transfer': HostHarnessTransferResultSchema,
  'host.harness_skills': HarnessSkillsResultSchema,
  'host.read_project_text': HostReadProjectTextResultSchema,
  'host.write_file': HostWriteFileResultSchema,
  'host.mkdir': HostPathMutationResultSchema,
  'host.move_path': HostPathMutationResultSchema,
  'host.snapshot_path': HostSnapshotPathResultSchema,
  'host.remove_path': HostPathMutationResultSchema,
  'host.browse_directory': HostBrowseDirectoryResultSchema,
  'host.paths_exist': HostPathsExistResultSchema,
  'host.inspect_directories': HostInspectDirectoriesResultSchema,
  'host.list_paths': HostListPathsResultSchema,
  'host.read_path': HostReadPathResultSchema,
  'host.file_metadata': HostFileMetadataResultSchema,
  'host.pick_folder': HostPickFolderResultSchema,
  'host.list_branches': HostListBranchesResultSchema,
  'workspace.status': WorkspaceStatusResultSchema,
  'workspace.diff': WorkspaceDiffResultSchema,
  'workspace.diffFiles': WorkspaceDiffFilesResultSchema,
  'workspace.diffPatch': WorkspaceDiffPatchResultSchema,
  'workspace.commit': WorkspaceCommitResultSchema,
  'workspace.squash_merge': WorkspaceSquashMergeResultSchema,
  'workspace.pull_request': WorkspacePullRequestResultSchema,
  'workspace.pull_request_ready': WorkspacePullRequestActionResultSchema,
  'workspace.pull_request_draft': WorkspacePullRequestActionResultSchema,
  'workspace.pull_request_merge': WorkspacePullRequestActionResultSchema,
  'workspace.pull_request_create': WorkspacePullRequestResultSchema,
  'workspace.processes.list': WorkspaceProcessesListResultSchema,
  'workspace.processes.kill': WorkspaceProcessesKillResultSchema,
  'project.clone': ProjectCloneResultSchema,
  'project.clone_default_path': ProjectCloneDefaultPathResultSchema,
  'project.catalogue.list': machineProjectPageSchema,
  'project.catalogue.register': z.object({ projects: z.array(machineProjectSchema).max(100) }).strict(),
  'codex.voice.transcribe': CodexVoiceTranscribeResultSchema,
  'codex.voice.status': CodexVoiceStatusResultSchema,
  'codex.inference.complete': CodexInferenceCompleteResultSchema,
  'interactive.resolve': InteractiveResolveResultSchema,
  'provider.cli_status': ProviderCliStatusResultSchema,
  'provider.cli_install': ProviderCliInstallResultSchema,
  'host.install_global_skills': HostInstallGlobalSkillsResultSchema,
  'host.global_skills_status': HostGlobalSkillsStatusResultSchema,
  'peer_daemon.status': PeerDaemonStatusResultSchema,
  'peer_daemon.restart': PeerDaemonRestartResultSchema,
  'peer_daemon.install': PeerDaemonInstallResultSchema,
  'peer_daemon.logs': PeerDaemonLogsResultSchema,
  'peer_tunnel.open': PeerTunnelOpenResultSchema,
  'peer_tunnel.close': PeerTunnelCloseResultSchema,
  'desktop.browser.list_instances': desktopBrowserResultSchemas['desktop.browser.list_instances'],
  'desktop.browser.list_tabs': desktopBrowserResultSchemas['desktop.browser.list_tabs'],
  'desktop.browser.create_tab': desktopBrowserResultSchemas['desktop.browser.create_tab'],
  'desktop.browser.reveal_tab': desktopBrowserResultSchemas['desktop.browser.reveal_tab'],
  'desktop.browser.close_tab': desktopBrowserResultSchemas['desktop.browser.close_tab'],
  'desktop.browser.capture_tab': desktopBrowserResultSchemas['desktop.browser.capture_tab'],
  'desktop.browser.acquire_control': desktopBrowserResultSchemas['desktop.browser.acquire_control'],
  'desktop.browser.open_connection': desktopBrowserResultSchemas['desktop.browser.open_connection'],
  'desktop.browser.release_control': desktopBrowserResultSchemas['desktop.browser.release_control'],
  'desktop.browser.list_import_sources': desktopBrowserResultSchemas['desktop.browser.list_import_sources'],
  'desktop.browser.import_cookies': desktopBrowserResultSchemas['desktop.browser.import_cookies']
} as const;

export const HostRpcErrorSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1)
}).strict();
export type HostRpcError = z.infer<typeof HostRpcErrorSchema>;

export const HostEnrollRequestSchema = z.object({
  protocolVersion: ProtocolVersionSchema,
  hostId: UuidSchema.optional(),
  hostName: HostNameSchema,
  instanceId: UuidSchema,
  homeDir: PathSchema.optional()
}).strict();
export type HostEnrollRequest = z.infer<typeof HostEnrollRequestSchema>;

export const HostEnrollResponseSchema = z.object({
  protocolVersion: ProtocolVersionSchema,
  hostId: UuidSchema,
  hostKey: z.string().min(32).max(512)
}).strict();
export type HostEnrollResponse = z.infer<typeof HostEnrollResponseSchema>;

export const HostHelloMessageSchema = z.object({
  type: z.literal('host.hello'),
  protocolVersion: ProtocolVersionSchema,
  hostId: UuidSchema,
  instanceId: UuidSchema
}).strict();
export type HostHelloMessage = z.infer<typeof HostHelloMessageSchema>;

export const HostHelloOkMessageSchema = z.object({
  type: z.literal('host.hello-ok'),
  protocolVersion: ProtocolVersionSchema,
  hostId: UuidSchema,
  productInstanceId: UuidSchema.optional(),
  enrollmentCapability: z.enum(['execution', 'peer.forward']).optional(),
  heartbeatIntervalMs: z.number().int().min(1_000).max(30_000).default(HOST_HEARTBEAT_INTERVAL_MS),
  leaseTimeoutMs: z.number().int().min(30_000).max(120_000).default(HOST_LEASE_TIMEOUT_MS),
  pluginHostGenerations: z.array(z.object({ pluginId: z.string().min(1).max(200), generation: z.string().min(1).max(200) }).strict()).max(4096).default([])
}).strict();
export type HostHelloOkMessage = z.infer<typeof HostHelloOkMessageSchema>;

/** Authoritative, bounded inventory of work still owned by this daemon lifetime. */
export const HostRuntimeSnapshotSchema = z.object({
  threads: z.array(z.object({
    threadId: UuidSchema,
    status: z.enum(['active', 'idle', 'error'])
  }).strict()).max(4096),
  loadedEnvironments: z.array(UuidSchema).max(4096)
}).strict();
export type HostRuntimeSnapshot = z.infer<typeof HostRuntimeSnapshotSchema>;
export const HostReadyMessageSchema = z.object({
  type: z.literal('host.ready'),
  protocolVersion: ProtocolVersionSchema,
  hostId: UuidSchema,
  instanceId: UuidSchema,
  runtime: HostRuntimeSnapshotSchema
}).strict();
export const HostReadyOkMessageSchema = z.object({
  type: z.literal('host.ready-ok'),
  protocolVersion: ProtocolVersionSchema,
  hostId: UuidSchema,
  instanceId: UuidSchema
}).strict();

export const HostHeartbeatMessageSchema = z.object({ type: z.literal('heartbeat') }).strict();
export const HostHeartbeatAckMessageSchema = z.object({ type: z.literal('heartbeat-ack') }).strict();

export const HostRpcRequestMessageSchema = z.object({
  type: z.literal('host-rpc.request'),
  protocolVersion: ProtocolVersionSchema,
  requestId: RequestIdSchema,
  command: HostRpcCommandSchema
}).strict();
export type HostRpcRequestMessage = z.infer<typeof HostRpcRequestMessageSchema>;

export const HostRpcResponseSuccessSchema = z.object({
  type: z.literal('host-rpc.response'),
  protocolVersion: ProtocolVersionSchema,
  requestId: RequestIdSchema,
  ok: z.literal(true),
  commandType: HostRpcCommandTypeSchema,
  result: z.unknown()
}).strict();

export const HostRpcResponseFailureSchema = z.object({
  type: z.literal('host-rpc.response'),
  protocolVersion: ProtocolVersionSchema,
  requestId: RequestIdSchema,
  ok: z.literal(false),
  commandType: HostRpcCommandTypeSchema.optional(),
  error: HostRpcErrorSchema
}).strict();

export const HostRpcResponseMessageSchema = z.union([
  HostRpcResponseSuccessSchema,
  HostRpcResponseFailureSchema
]);
export type HostRpcResponseMessage = z.infer<typeof HostRpcResponseMessageSchema>;

export const HostEventKindSchema = z.enum([
  'thread.started',
  'thread.event',
  'turn.completed',
  'turn.failed',
  'terminal.output',
  'terminal.exited',
  'environment.provision.progress',
  'project.clone.progress',
  'project.catalogue.changed',
  'desktop.browser.changed',
  'plugin.host.worker-exited',
  'plugin.host.signal'
]);
export type HostEventKind = z.infer<typeof HostEventKindSchema>;

/** Host-emitted work evidence. Sequence is assigned by the server, never the host. */
export const HostEventEnvelopeSchema = z.object({
  threadId: UuidSchema.optional(),
  terminalId: UuidSchema.optional(),
  kind: HostEventKindSchema,
  payload: z.unknown().optional()
}).strict();
export type HostEventEnvelope = z.infer<typeof HostEventEnvelopeSchema>;

export const HostEventBatchMessageSchema = z.object({
  type: z.literal('host.event'),
  protocolVersion: ProtocolVersionSchema,
  hostId: UuidSchema,
  instanceId: UuidSchema,
  batchId: UuidSchema.optional(),
  events: z.array(HostEventEnvelopeSchema).min(1).max(256)
}).strict();
export type HostEventBatchMessage = z.infer<typeof HostEventBatchMessageSchema>;

export const HostEventAckMessageSchema = z.object({
  type: z.literal('host.event-ack'),
  protocolVersion: ProtocolVersionSchema,
  batchId: UuidSchema.optional(),
  accepted: z.number().int().nonnegative(),
  rejected: z.array(z.object({
    index: z.number().int().nonnegative(),
    reason: z.string().min(1)
  }))
}).strict();
export type HostEventAckMessage = z.infer<typeof HostEventAckMessageSchema>;

export const HostDaemonWsInboundSchema = z.union([
  HostHelloMessageSchema,
  HostReadyMessageSchema,
  HostRpcResponseSuccessSchema,
  HostRpcResponseFailureSchema,
  HostEventBatchMessageSchema
]);
export type HostDaemonWsInbound = z.infer<typeof HostDaemonWsInboundSchema>;

export const HostDaemonWsOutboundSchema = z.discriminatedUnion('type', [
  HostRpcRequestMessageSchema,
  HostEventAckMessageSchema,
  HostHelloOkMessageSchema,
  HostReadyOkMessageSchema
]);
export type HostDaemonWsOutbound = z.infer<typeof HostDaemonWsOutboundSchema>;

export function parseHostRpcResult(
  commandType: HostRpcCommandType,
  result: unknown
): unknown {
  return HostRpcResultSchemaByType[commandType].parse(result);
}

export { environmentStatusSchema, workspaceProvisionTypeSchema };
