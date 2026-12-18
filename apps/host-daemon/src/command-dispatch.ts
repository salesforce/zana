import { ProjectCatalogue } from './project-catalogue.js';
import type { SavedMachineEnvironment } from './saved-machine-environment.js';
import { listHostCommands } from "./native-root-scan.js";
import { inspectDirectories } from './inspect-directories.js';
import { discoverCliOnHost } from './cli-discovery.js';
import { buildMcpCatalogueWithNotes } from './mcp-catalogue.js';
import type { CliTerminalStartCommand } from '@zana-ai/zcc-contracts/cli-terminal';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { realpath, stat as asyncStat, opendir, open } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, sep } from 'node:path';
import { homedir } from 'node:os';
import { resolveZccDataDir } from './host-config.js';
import { isWithin, resolveContainedReal } from '@zana-ai/zcc-path-confine';
import type {
  HostDirEntry,
  HostEventEnvelope,
  HostListedFile,
  HostRpcCommand,
  ProviderAgentDescriptorsResult,
  ProviderListModelsResult,
  ProviderHealthResult,
  ProviderStatusResult,
  ThreadResumeFields,
  ThreadSettingsUpdateCommandSchema,
  ThreadSettingsUpdateResult,
  ThreadStartCommandSchema
} from '@zana-ai/zcc-contracts/host-rpc';
import type { z } from 'zod';
import { harnessFamilyOf, parseProfile } from '@zana-ai/zcc-domain/launch-provider';
import { PERSONAL_WORKSPACE_DIR_NAME } from '@zana-ai/zcc-domain';
import type { AppConfig } from '@zana-ai/zcc-domain/product';
import type { PendingInteractionResolution, PromptInput } from '@zana-ai/zcc-domain/thread-runtime';
import { snapshotHostPath } from './host-tree-snapshot.js';
import {
  killProcessesWithCwdUnder,
  listProcessesWithCwdUnder,
  WORKSPACE_PROCESS_LIST_CAP
} from '@zana-ai/zcc-agent-process-utils';
import {
  readCheckoutHead,
  readCheckoutHistory,
  discardCheckoutFile,
  WorkspaceError,
  cloneProject,
  destroyWorkspace,
  provisionWorkspace,
  resolveCloneDefaultPath,
  workspaceBranches,
  workspaceCommit,
  workspaceDiff,
  workspaceDiffFiles,
  workspaceDiffPatch,
  workspacePullRequest,
  workspacePullRequestAction,
  workspacePullRequestCreate,
  workspaceSquashMerge,
  workspaceStatus
} from '@zana-ai/zcc-host-workspace';
import { probeExtraAcpAgents } from './extra-acp-agent-probes.js';
import { verifyHarnesses } from './harness/harness-verify.js';
import { registrationFor, invalidateHarnessModelCatalog, discoverHarnessModelInventories } from './harness/registry.js';
import { HostCommandError } from './host-command-error.js';
import { ExecutionLeases } from './execution-leases.js';
import { readConfinedFileRange } from './read-file-range.js';
import { transcribeCodexVoice } from './codex-voice-transcribe.js';
import { probeCodexVoiceStatus } from './codex-voice-status.js';
import { completeCodexInference } from './codex-inference-complete.js';
import { getProviderCliStatus, runProviderCliInstall } from './provider-cli-health.js';
import { installGlobalSkills, readGlobalSkillsStatus } from './global-skills.js';
import {
  createSystemPeerDaemonSsh,
  peerDaemonInstall,
  peerDaemonConnectInstall,
  peerDaemonLogs,
  peerDaemonRestart,
  peerDaemonStatus,
  type PeerDaemonSsh
} from './peer-daemon.js';
import {
  browseHostDirectory,
  checkHostPathsExist,
  listHostPaths,
  mkdirHostPath,
  moveHostPath,
  pickHostFolder,
  readHostFileMetadata,
  readHostPath,
  resolveHostFsRoot,
  removeHostPath,
  writeHostFile
} from './host-fs.js';
import type { DesktopBrowserBroker } from './desktop-browser-broker.js';
import type { DesktopBrowserCommand } from '@zana-ai/zcc-host-daemon-contract';
import { PeerForwarder, type LocalPeerAppResolver } from './peer-forward.js';

import type { PluginHostManager } from './plugin-host-manager.js';
import type { MachineEnvironment } from './machine-environment.js';

export type ThreadSettingsUpdateInput = Pick<z.infer<typeof ThreadSettingsUpdateCommandSchema>, 'threadId' | 'revision' | 'fromMode' | 'options'>;

const MAX_LISTED_FILES = 500;
const MAX_DIR_ENTRIES = 2000;
const MAX_READ_BYTES = 1_000_000;
const MAX_IMAGE_READ_BYTES = 10 * 1024 * 1024;
const IMAGE_EXTS = new Set(['.svg', '.png', '.jpg', '.jpeg', '.gif', '.webp']);

function isImageRelPath(relPath: string): boolean {
  return IMAGE_EXTS.has(extname(relPath).toLowerCase());
}
const LIST_DIR_DENY = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.turbo',
  '.DS_Store'
]);

export type ThreadStartFields = z.infer<typeof ThreadStartCommandSchema>;

export type ThreadWorkInput = Omit<ThreadStartFields, 'type' | 'cwd' | 'existingEnvironment' | 'executionLease'> & {
  cwd: string;
  acpMode?: string;
};

export type ThreadResumeInput = {
  threadId: string;
  environmentId: string;
  projectId: string;
  providerId: string;
  providerThreadId: string;
  cwd: string;
  bridgeLaunch?: ThreadStartFields['bridgeLaunch'];
  permissionMode?: ThreadStartFields['permissionMode'];
  model?: string;
  reasoningLevel?: ThreadWorkInput['reasoningLevel'];
  serviceTier?: string;
  acpMode?: string;
  claudeCodePermissionMode?: 'plan';
  providerOptions?: Record<string, unknown>;
  dynamicTools?: ThreadStartFields['dynamicTools'];
  instructions?: ThreadStartFields['instructions'];
  sessionKind?: 'automated';
  automatedSkillIds?: ThreadStartFields['automatedSkillIds'];
  /** Strict resume: reload natively or fail; never fall back to a fresh session. */
  requireNativeLoad?: true;
};

export type ThreadRewindPrepareInput = {
  threadId: string;
  environmentId: string;
  leaseId: string;
  projectId: string;
  providerId: string;
  sourceProviderThreadId: string;
  retainThroughProviderCheckpoint: string;
  cwd: string;
  bridgeLaunch?: ThreadStartFields['bridgeLaunch'];
  permissionMode?: ThreadStartFields['permissionMode'];
  model?: string;
  reasoningLevel?: ThreadWorkInput['reasoningLevel'];
  automatedSkillIds?: ThreadStartFields['automatedSkillIds'];
};

export type ThreadArchiveInput = {
  threadId: string;
  environmentId: string;
  providerId: string;
  providerThreadId: string;
  cwd: string;
  bridgeLaunch?: ThreadStartFields['bridgeLaunch'];
};

export interface CommandRuntime {
  executionLeases?: ExecutionLeases;
  projectCatalogue?: ProjectCatalogue;
  previewTunnel?: import('./preview-tunnel.js').HostPreviewTunnel;
  pluginHosts?: PluginHostManager;
  dataDir: string;
  environments: Map<string, {
    path: string;
    workspaceProvisionType: 'unmanaged' | 'managed-worktree' | 'personal';
    sourcePath?: string;
  }>;
  threads: Map<string, { environmentId: string; providerId: string }>;
  terminals: Map<string, { cwd: string }>;
  provisionSignals: Map<string, AbortController>;
  lanes: Map<string, Promise<void>>;
  loadConfig: () => AppConfig;
  verifyProviders: () => Promise<ProviderStatusResult>;
  emit: (event: HostEventEnvelope) => void;
  startWork?: (input: ThreadWorkInput) => Promise<{ providerThreadId?: string; sessionRestorable?: boolean } | void>;
  submitTurn?: (input: {
    threadId: string;
    input: PromptInput[];
    mode?: string;
    model?: string;
    reasoningLevel?: ThreadWorkInput['reasoningLevel'];
    serviceTier?: string;
    acpMode?: string;
    claudeCodePermissionMode?: 'plan';
    providerOptions?: Record<string, unknown>;
    clientRequestId?: ThreadWorkInput['clientRequestId'];
    permissionMode?: ThreadWorkInput['permissionMode'];
    permissionEscalation?: 'ask' | 'deny';
    expectedTurnId?: string;
  }) => Promise<void>;
  resumeWork?: (input: ThreadResumeInput) => Promise<{ providerThreadId?: string; nativeLoaded?: boolean } | void>;
  resizeWork?: (input: { threadId: string; cols: number; rows: number }) => Promise<void>;
  writeWork?: (input: { threadId: string; data: string }) => Promise<void>;
  stopWork?: (input: { threadId: string }) => Promise<void>;
  cancelPlan?: (input: { threadId: string; expectedTurnId: string }) => Promise<boolean>;
  stopBackgroundTask?: (input: { threadId: string; itemId: string }) => Promise<boolean>;
  retainThread?: (input: { threadId: string; retainUntilMs: number }) => Promise<void>;
  deliverInteractiveResolve?: (input: {
    threadId: string;
    interactionId: string;
    providerId: string;
    providerThreadId: string;
    providerRequestId: string;
    resolution: PendingInteractionResolution;
  }) => void;
  prepareRewind?: (input: ThreadRewindPrepareInput) => Promise<{ providerThreadId: string }>;
  discardRewind?: (input: { leaseId: string; environmentId: string }) => Promise<void>;
  renameWork?: (input: { threadId: string; title: string }) => Promise<void>;
  archiveWork?: (input: ThreadArchiveInput) => Promise<void>;
  unarchiveWork?: (input: ThreadArchiveInput) => Promise<void>;
  clearGoal?: (input: { threadId: string }) => Promise<{ cleared: boolean }>;
  updateThreadSettings?: (input: ThreadSettingsUpdateInput) => Promise<ThreadSettingsUpdateResult>;
  startTerminal?: (input: { sessionId: string; cwd: string; cols: number; rows: number; command?: string }) => Promise<{ pid?: number } | void>;
  startCliTerminal?: (input: CliTerminalStartCommand) => Promise<{ pid?: number }>;
  writeTerminal?: (input: { sessionId: string; data: string }) => Promise<void>;
  resizeTerminal?: (input: { sessionId: string; cols: number; rows: number }) => Promise<void>;
  stopTerminal?: (input: { sessionId: string }) => Promise<void>;
  listModels?: (input: {
    providerId: string;
    bridgeLaunch: NonNullable<ThreadWorkInput['bridgeLaunch']>;
    cwd?: string;
    lazy?: boolean;
  }) => Promise<ProviderListModelsResult>;
  providerHealth?: (input: {
    providerId: string;
    bridgeLaunch: NonNullable<ThreadWorkInput['bridgeLaunch']>;
    cwd?: string;
  }) => Promise<ProviderHealthResult>;
  homeDir?: string;
  peerSsh: PeerDaemonSsh;
  peerForwarder?: PeerForwarder;
  desktopBrowserBroker?: DesktopBrowserBroker;
  /** In-memory environment pushed by the server (host.environment.replace). */
  machineEnvironment?: MachineEnvironment;
  savedEnvironment?: SavedMachineEnvironment;
}

export function createCommandRuntime(options: {
  pluginHosts?: PluginHostManager;
  dataDir?: string;
  loadConfig?: () => AppConfig;
  verifyProviders?: () => Promise<ProviderStatusResult>;
  emit?: (event: HostEventEnvelope) => void;
  startWork?: (input: ThreadWorkInput) => Promise<{ providerThreadId?: string; sessionRestorable?: boolean } | void>;
  submitTurn?: (input: {
    threadId: string;
    input: PromptInput[];
    mode?: string;
    model?: string;
    reasoningLevel?: ThreadWorkInput['reasoningLevel'];
    serviceTier?: string;
    acpMode?: string;
    claudeCodePermissionMode?: 'plan';
    providerOptions?: Record<string, unknown>;
    clientRequestId?: ThreadWorkInput['clientRequestId'];
    permissionMode?: ThreadWorkInput['permissionMode'];
    permissionEscalation?: 'ask' | 'deny';
    expectedTurnId?: string;
  }) => Promise<void>;
  resumeWork?: (input: ThreadResumeInput) => Promise<{ providerThreadId?: string; nativeLoaded?: boolean } | void>;
  resizeWork?: (input: { threadId: string; cols: number; rows: number }) => Promise<void>;
  writeWork?: (input: { threadId: string; data: string }) => Promise<void>;
  stopWork?: (input: { threadId: string }) => Promise<void>;
  cancelPlan?: (input: { threadId: string; expectedTurnId: string }) => Promise<boolean>;
  stopBackgroundTask?: (input: { threadId: string; itemId: string }) => Promise<boolean>;
  retainThread?: (input: { threadId: string; retainUntilMs: number }) => Promise<void>;
  deliverInteractiveResolve?: (input: {
    threadId: string;
    interactionId: string;
    providerId: string;
    providerThreadId: string;
    providerRequestId: string;
    resolution: PendingInteractionResolution;
  }) => void;
  prepareRewind?: (input: ThreadRewindPrepareInput) => Promise<{ providerThreadId: string }>;
  discardRewind?: (input: { leaseId: string; environmentId: string }) => Promise<void>;
  renameWork?: (input: { threadId: string; title: string }) => Promise<void>;
  archiveWork?: (input: ThreadArchiveInput) => Promise<void>;
  unarchiveWork?: (input: ThreadArchiveInput) => Promise<void>;
  clearGoal?: (input: { threadId: string }) => Promise<{ cleared: boolean }>;
  updateThreadSettings?: (input: ThreadSettingsUpdateInput) => Promise<ThreadSettingsUpdateResult>;
  startTerminal?: (input: { sessionId: string; cwd: string; cols: number; rows: number; command?: string }) => Promise<{ pid?: number } | void>;
  startCliTerminal?: (input: CliTerminalStartCommand) => Promise<{ pid?: number }>;
  writeTerminal?: (input: { sessionId: string; data: string }) => Promise<void>;
  resizeTerminal?: (input: { sessionId: string; cols: number; rows: number }) => Promise<void>;
  stopTerminal?: (input: { sessionId: string }) => Promise<void>;
  listModels?: (input: {
    providerId: string;
    bridgeLaunch: NonNullable<ThreadWorkInput['bridgeLaunch']>;
    cwd?: string;
    lazy?: boolean;
  }) => Promise<ProviderListModelsResult>;
  providerHealth?: (input: {
    providerId: string;
    bridgeLaunch: NonNullable<ThreadWorkInput['bridgeLaunch']>;
    cwd?: string;
  }) => Promise<ProviderHealthResult>;
  homeDir?: string;
  peerSsh?: PeerDaemonSsh;
  desktopBrowserBroker?: DesktopBrowserBroker;
  machineEnvironment?: MachineEnvironment;
  savedEnvironment?: SavedMachineEnvironment;
  resolveLocalPeerApp?: LocalPeerAppResolver;
  peerForwardFetch?: typeof fetch;
}): CommandRuntime {
  const terminals = new Map<string, { cwd: string }>();
  const loadConfig = options.loadConfig ?? (() => ({ version: 1, theme: 'dark', shell: '/bin/zsh', claudeBinary: 'claude', fontSize: 13, lastProjectId: null }) as AppConfig);
  return {
    pluginHosts: options.pluginHosts,
    dataDir: options.dataDir ?? resolveZccDataDir(),
    loadConfig,
    environments: new Map(),
    threads: new Map(),
    terminals,
    provisionSignals: new Map(),
    lanes: new Map(),
    emit: event => {
      if (event.kind === 'terminal.exited' && event.terminalId) terminals.delete(event.terminalId);
      options.emit?.(event);
    },
    startWork: options.startWork,
    submitTurn: options.submitTurn,
    resumeWork: options.resumeWork,
    resizeWork: options.resizeWork,
    writeWork: options.writeWork,
    stopWork: options.stopWork,
    cancelPlan: options.cancelPlan,
    stopBackgroundTask: options.stopBackgroundTask,
    retainThread: options.retainThread,
    deliverInteractiveResolve: options.deliverInteractiveResolve,
    prepareRewind: options.prepareRewind,
    discardRewind: options.discardRewind,
    renameWork: options.renameWork,
    archiveWork: options.archiveWork,
    unarchiveWork: options.unarchiveWork,
    clearGoal: options.clearGoal,
    updateThreadSettings: options.updateThreadSettings,
    startTerminal: options.startTerminal,
    startCliTerminal: options.startCliTerminal,
    writeTerminal: options.writeTerminal,
    resizeTerminal: options.resizeTerminal,
    stopTerminal: options.stopTerminal,
    listModels: options.listModels,
    providerHealth: options.providerHealth,
    homeDir: options.homeDir,
    peerSsh: options.peerSsh ?? createSystemPeerDaemonSsh(),
    peerForwarder: new PeerForwarder({ resolveLocalPeerApp: options.resolveLocalPeerApp, fetchFn: options.peerForwardFetch }),
    desktopBrowserBroker: options.desktopBrowserBroker,
    machineEnvironment: options.machineEnvironment,
    savedEnvironment: options.savedEnvironment,
    verifyProviders: options.verifyProviders ?? (async () => {
      const [results, extraInstalledAgents] = await Promise.all([
        verifyHarnesses(loadConfig()),
        probeExtraAcpAgents()
      ]);
      return { providers: results, extraInstalledAgents };
    })
  };
}

function personalProvisionPath(runtime: CommandRuntime, environmentId: string, requested: string): string {
  return isWithin(requested, runtime.dataDir)
    ? requested
    : join(runtime.dataDir, PERSONAL_WORKSPACE_DIR_NAME, environmentId);
}

async function withEnvironmentLane<T>(runtime: CommandRuntime, environmentId: string, run: () => Promise<T>): Promise<T> {
  const previous = runtime.lanes.get(environmentId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  runtime.lanes.set(environmentId, tail);
  await previous;
  try {
    return await run();
  } finally {
    release();
    if (runtime.lanes.get(environmentId) === tail) runtime.lanes.delete(environmentId);
  }
}

function mapWorkspaceError(error: unknown): never {
  if (error instanceof WorkspaceError) {
    throw new HostCommandError(error.code, error.message);
  }
  if (error instanceof HostCommandError) throw error;
  throw new HostCommandError('internal', error instanceof Error ? error.message : String(error));
}

function providerFamily(providerId: string): string | null {
  const profile = parseProfile(providerId);
  if (!profile) return null;
  if (profile === 'shell') return 'shell';
  return harnessFamilyOf(profile);
}

function providerAvailable(status: ProviderStatusResult, providerId: string): boolean {
  const family = providerFamily(providerId);
  if (!family) return false;
  if (family === 'shell') return true;
  const provider = status.providers.find((entry) => entry.family === family);
  return Boolean(provider?.installed && provider.enabled);
}

function confineThreadCwd(environmentPath: string, requested?: string): string {
  if (!requested) return environmentPath;
  let realEnv: string;
  let realRequested: string;
  try {
    // Native realpath expands Windows 8.3 short names (RUNNER~1) and casing, so
    // a short-form cwd and a long-form environment compare in one shape.
    realEnv = realpathSync.native(environmentPath);
    realRequested = realpathSync.native(requested);
  } catch (error) {
    throw new HostCommandError('cwd-escape', 'cwd is outside the environment');
  }
  if (!isWithin(realRequested, realEnv)) {
    throw new HostCommandError('cwd-escape', 'cwd is outside the environment');
  }
  return realRequested;
}

async function applyThreadResume(
  runtime: CommandRuntime,
  command: {
    threadId: string;
    environmentId: string;
  } & ThreadResumeFields & { requireNativeLoad?: true }
): Promise<{ threadId: string; resumed: true; providerThreadId?: string; nativeLoaded?: boolean }> {
  const environment = runtime.environments.get(command.environmentId);
  const environmentPath = environment?.path ?? command.cwd;
  if (!environmentPath) {
    throw new HostCommandError('environment_not_ready', 'environment is not provisioned');
  }
  const cwd = confineThreadCwd(environmentPath, command.cwd);
  let providerThreadId = command.providerThreadId;
  let nativeLoaded = false;
  if (runtime.resumeWork) {
    const resumed = await runtime.resumeWork({
      threadId: command.threadId,
      environmentId: command.environmentId,
      projectId: command.projectId,
      providerId: command.providerId,
      providerThreadId: command.providerThreadId,
      cwd,
      bridgeLaunch: command.bridgeLaunch,
      permissionMode: command.permissionMode,
      model: command.model,
      reasoningLevel: command.reasoningLevel,
      serviceTier: command.serviceTier,
      acpMode: command.acpMode,
      claudeCodePermissionMode: command.claudeCodePermissionMode,
      providerOptions: command.providerOptions,
      dynamicTools: command.dynamicTools,
      instructions: command.instructions,
      sessionKind: command.sessionKind,
      automatedSkillIds: command.automatedSkillIds,
      ...(command.requireNativeLoad === true ? { requireNativeLoad: true as const } : {})
    });
    providerThreadId = resumed?.providerThreadId ?? providerThreadId;
    nativeLoaded = resumed?.nativeLoaded === true;
  }
  runtime.threads.set(command.threadId, {
    environmentId: command.environmentId,
    providerId: command.providerId
  });
  if (!environment) {
    runtime.environments.set(command.environmentId, {
      path: environmentPath,
      workspaceProvisionType: 'unmanaged'
    });
  }
  return {
    threadId: command.threadId,
    resumed: true as const,
    ...(providerThreadId ? { providerThreadId } : {}),
    // Only strict resumes report it; a runtime that cannot confirm fails closed (false).
    ...(command.requireNativeLoad === true ? { nativeLoaded } : {})
  };
}

async function resumeThreadRuntimeIfMissing(
  runtime: CommandRuntime,
  command: Extract<HostRpcCommand, { type: 'turn.submit' }>
): Promise<void> {
  if (runtime.threads.has(command.threadId)) return;
  if (!command.resume?.providerThreadId) {
    throw new HostCommandError('unknown_thread', 'thread is not running on this host');
  }
  await applyThreadResume(runtime, {
    threadId: command.threadId,
    environmentId: command.environmentId,
    ...command.resume,
    // Apply the current selection before reopening the provider. Some ACP
    // agents validate their model during session/load, before turn.submit.
    model: command.model ?? command.resume.model,
    reasoningLevel: command.reasoningLevel ?? command.resume.reasoningLevel,
    serviceTier: command.serviceTier ?? command.resume.serviceTier,
    acpMode: command.acpMode ?? command.resume.acpMode,
    claudeCodePermissionMode: command.claudeCodePermissionMode ?? command.resume.claudeCodePermissionMode,
    providerOptions: command.providerOptions
      ? { ...command.resume.providerOptions, ...command.providerOptions }
      : command.resume.providerOptions
  });
}

function requireEnvironment(
  runtime: CommandRuntime,
  environmentId: string
): { path: string; workspaceProvisionType: 'unmanaged' | 'managed-worktree' | 'personal' } {
  const environment = runtime.environments.get(environmentId);
  if (!environment) {
    throw new HostCommandError('environment_not_ready', 'environment is not provisioned');
  }
  return environment;
}

async function restoreThreadStartEnvironment(
  runtime: CommandRuntime,
  environmentId: string,
  workspace: NonNullable<ThreadStartFields['existingEnvironment']>
): Promise<void> {
  await withEnvironmentLane(runtime, environmentId, async () => {
    if (runtime.environments.has(environmentId)) return;
    let path: string;
    try {
      if (!isAbsolute(workspace.path)) throw new Error('not absolute');
      path = await realpath(workspace.path);
      // Provisioning stored the canonical host path. A replacement symlink
      // must not redirect a resumed fork into a different checkout.
      if (relative(workspace.path, path) !== '' || !(await asyncStat(path)).isDirectory()) {
        throw new Error('not the original directory');
      }
    } catch {
      throw new HostCommandError('environment_not_ready', 'The conversation workspace is unavailable on this machine');
    }
    runtime.environments.set(environmentId, { path, workspaceProvisionType: workspace.workspaceProvisionType });
  });
}

function requireThread(runtime: CommandRuntime, threadId: string): { environmentId: string; providerId: string } {
  const thread = runtime.threads.get(threadId);
  if (!thread) {
    throw new HostCommandError('unknown_thread', 'thread is not running on this host');
  }
  return thread;
}

function requireTerminal(runtime: CommandRuntime, sessionId: string): { cwd: string } {
  const session = runtime.terminals.get(sessionId);
  if (!session) {
    throw new HostCommandError('unknown_terminal', 'terminal is not running on this host');
  }
  return session;
}

async function listRoot(root: string): Promise<HostListedFile[]> {
  let base: string;
  try { base = await realpath(root); if (!(await asyncStat(base)).isDirectory()) return []; } catch { return []; }
  const files: HostListedFile[] = [];
  const stack = [{ path: base, depth: 0 }];
  const seen = new Set<string>();
  let inspected = 0;
  while (stack.length && files.length < MAX_LISTED_FILES && inspected < 4000) {
    const next = stack.pop()!;
    if (seen.has(next.path) || next.depth > 32) continue;
    seen.add(next.path);
    try {
      const dir = await opendir(next.path);
      for await (const entry of dir) {
        if (++inspected > 4000 || files.length >= MAX_LISTED_FILES) break;
        const full = join(next.path, entry.name);
        let canonical: string, info;
        try { canonical = await realpath(full); info = await asyncStat(canonical); } catch { continue; }
        if (!isWithin(canonical, base)) continue;
        const relPath = relative(base, canonical).split(sep).join('/');
        if (!relPath || relPath === 'index.json') continue;
        files.push({ root, relPath, bytes: info.isFile() ? info.size : 0, kind: info.isDirectory() ? 'dir' : 'file' });
        if (info.isDirectory()) stack.push({ path: canonical, depth: next.depth + 1 });
      }
    } catch { continue; }
  }
  return files;
}

async function resolveListDirTarget(root: string, relPath: string): Promise<string | null> {
  if (!relPath.trim() || relPath.trim() === '.') {
    try { const base = await realpath(root); return (await asyncStat(base)).isDirectory() ? base : null; } catch { return null; }
  }
  return resolveContainedReal(root, relPath);
}

async function listDirShallow(absDir: string): Promise<HostDirEntry[]> {
  const out: HostDirEntry[] = [];
  try {
    const dir = await opendir(absDir);
    for await (const entry of dir) {
      if (LIST_DIR_DENY.has(entry.name)) continue;
      const full = join(absDir, entry.name);
      let kind: 'file' | 'dir' = entry.isDirectory() ? 'dir' : 'file';
      if (entry.isSymbolicLink()) {
        try { kind = (await asyncStat(full)).isDirectory() ? 'dir' : 'file'; } catch { continue; }
      }
      out.push({ name: entry.name, kind, path: full });
      if (out.length >= MAX_DIR_ENTRIES) break;
    }
  } catch { return []; }
  return out.sort((a, b) => a.kind !== b.kind ? (a.kind === 'dir' ? -1 : 1) : a.name.localeCompare(b.name));
}

async function requestDesktopBrowser(
  runtime: CommandRuntime,
  command: Extract<HostRpcCommand, { type: `desktop.browser.${string}` }>
): Promise<unknown> {
  const broker = runtime.desktopBrowserBroker;
  if (!broker) {
    throw new HostCommandError('unknown_command', 'desktop browser broker is not available');
  }
  try {
    return await broker.request(command as DesktopBrowserCommand);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const unavailable = /disconnected from server|unavailable or generation is stale|broker is disconnected/i.test(
      message
    );
    throw new HostCommandError(
      unavailable ? 'desktop_browser_unavailable' : 'desktop_browser_failed',
      message
    );
  }
}

export async function dispatchHostCommand(
  runtime: CommandRuntime,
  command: HostRpcCommand
): Promise<unknown> {
  switch (command.type) {
    case 'provider.cli_discovery':
      return discoverCliOnHost(command, runtime.loadConfig());
    case 'provider.status': {
      const status = await runtime.verifyProviders();
      if (!command.includeModelInventory) return status;
      return { ...status, modelInventories: await discoverHarnessModelInventories(status.providers, {
        cwd: homedir(), config: runtime.loadConfig()
      }) };
    }
    case 'provider.agent_descriptors': {
      const profile = parseProfile(command.profile);
      if (!profile) {
        return { status: 'failure' } satisfies ProviderAgentDescriptorsResult;
      }
      const registration = profile ? registrationFor(profile) : undefined;
      if (!registration?.discoverAgentDescriptors) {
        return { status: 'failure' } satisfies ProviderAgentDescriptorsResult;
      }
      const verified = (await runtime.verifyProviders()).providers.find(
        (entry) => entry.family === registration.id
      );
      if (!verified?.enabled || !verified.installed) {
        return { status: 'failure' } satisfies ProviderAgentDescriptorsResult;
      }
      return registration.discoverAgentDescriptors({
        profile,
        cwd: command.cwd,
        config: runtime.loadConfig(),
        refresh: command.refresh
      });
    }
    case 'provider.list_models': {
      if (!runtime.listModels) {
        throw new HostCommandError('unsupported', 'model listing is not available on this host');
      }
      let cwd: string | undefined;
      if (command.cwd !== undefined) {
        try {
          cwd = await realpath(command.cwd);
          if (!(await asyncStat(cwd)).isDirectory()) throw new Error('not a directory');
        } catch {
          throw new HostCommandError('invalid_request', 'model discovery cwd is unavailable');
        }
      }
      const listed = await runtime.listModels({
        providerId: command.providerId,
        bridgeLaunch: command.bridgeLaunch,
        ...(cwd !== undefined ? { cwd } : {}),
        ...(command.lazy === true ? { lazy: true } : {})
      });
      invalidateHarnessModelCatalog(command.providerId);
      return listed;
    }
    case 'provider.health': {
      if (!runtime.providerHealth) {
        throw new HostCommandError('unsupported', 'provider health is not available on this host');
      }
      return runtime.providerHealth({
        providerId: command.providerId,
        bridgeLaunch: command.bridgeLaunch,
        ...(command.cwd !== undefined ? { cwd: command.cwd } : {})
      });
    }
    case 'environment.provision': {
      return withEnvironmentLane(runtime, command.environmentId, async () => {
        try {
          const controller = new AbortController();
          runtime.provisionSignals.set(command.environmentId, controller);
          const onProgress = command.initiator
            ? (entry: { type: string; key: string; text: string }) => {
              runtime.emit({
                threadId: command.initiator!.threadId,
                kind: 'environment.provision.progress',
                payload: entry
              });
            }
            : undefined;
          const provisioned = command.workspaceProvisionType === 'unmanaged'
            ? await provisionWorkspace({
                workspaceProvisionType: 'unmanaged',
                path: command.path,
                checkout: command.checkout,
                onProgress,
                signal: controller.signal
              })
            : command.workspaceProvisionType === 'personal'
              ? await provisionWorkspace({
                  workspaceProvisionType: 'personal',
                  targetPath: personalProvisionPath(runtime, command.environmentId, command.targetPath),
                  onProgress,
                  signal: controller.signal
                })
              : await provisionWorkspace({
                  workspaceProvisionType: 'managed-worktree',
                  sourcePath: command.sourcePath,
                  targetPath: command.targetPath,
                  branchName: command.branchName,
                  baseBranch: command.baseBranch,
                  setupTimeoutMs: command.setupTimeoutMs,
                  onProgress,
                  signal: controller.signal
                });
          runtime.environments.set(command.environmentId, {
            path: provisioned.discovered.path,
            workspaceProvisionType: command.workspaceProvisionType,
            ...(command.workspaceProvisionType === 'managed-worktree'
              ? { sourcePath: command.sourcePath }
              : {})
          });
          return {
            environmentId: command.environmentId,
            ...provisioned.discovered,
            transcript: provisioned.transcript
          };
        } catch (error) {
          mapWorkspaceError(error);
        } finally {
          runtime.provisionSignals.delete(command.environmentId);
        }
      });
    }
    case 'environment.provision.cancel': {
      runtime.provisionSignals.get(command.environmentId)?.abort();
      return { environmentId: command.environmentId, cancelled: true as const };
    }
    case 'environment.destroy': {
      return withEnvironmentLane(runtime, command.environmentId, async () => {
        try {
          const stored = runtime.environments.get(command.environmentId);
          if (command.cleanWorktree && (!stored?.sourcePath || stored.path !== command.workspacePath
            || stored.workspaceProvisionType !== 'managed-worktree' || command.workspaceProvisionType !== 'managed-worktree')) {
            throw new HostCommandError('environment_not_ready', 'Cannot confirm managed worktree identity');
          }
          await runtime.executionLeases?.releaseEnvironment(command.environmentId);
          await destroyWorkspace({
            cleanWorktree: command.cleanWorktree,
            path: command.workspacePath,
            workspaceProvisionType: command.workspaceProvisionType,
            sourcePath: stored?.sourcePath
          });
          runtime.environments.delete(command.environmentId);
          runtime.executionLeases?.forget(command.environmentId);
          return { environmentId: command.environmentId, destroyed: true as const };
        } catch (error) {
          mapWorkspaceError(error);
        }
      });
    }
    case 'thread.start': {
      const { existingEnvironment } = command;
      if (existingEnvironment && !runtime.environments.has(command.environmentId)) {
        await restoreThreadStartEnvironment(runtime, command.environmentId, existingEnvironment);
      }
      const environment = requireEnvironment(runtime, command.environmentId);
      if (!command.bridgeLaunch && !providerAvailable(await runtime.verifyProviders(), command.providerId)) {
        throw new HostCommandError('provider_unavailable', `provider CLI is not available: ${command.providerId}`);
      }
      const cwd = confineThreadCwd(environment.path, command.cwd);
      runtime.executionLeases?.guard(command.threadId, command.environmentId);
      const checkLease = command.executionLease && (runtime.executionLeases ??= new ExecutionLeases(runtime))
        .start(command.threadId, command.environmentId, command.executionLease);
      let providerThreadId: string | undefined;
      let sessionRestorable: boolean | undefined;
      if (runtime.startWork) {
        const { type: _type, cwd: _cwd, existingEnvironment: _existingEnvironment, executionLease: _lease, ...rest } = command;
        const started = await runtime.startWork({ ...rest, cwd }).catch(error => {
          if (checkLease) void runtime.executionLeases?.stop(command.threadId)?.catch(() => {});
          throw error;
        });
        checkLease?.();
        providerThreadId = started?.providerThreadId;
        sessionRestorable = started?.sessionRestorable;
      }
      runtime.threads.set(command.threadId, {
        environmentId: command.environmentId,
        providerId: command.providerId
      });
      runtime.emit({ threadId: command.threadId, kind: 'thread.started' });
      return {
        threadId: command.threadId,
        started: true as const,
        ...(providerThreadId ? { providerThreadId } : {}),
        ...(sessionRestorable !== undefined ? { sessionRestorable } : {})
      };
    }
    case 'thread.resize': {
      if (!runtime.threads.has(command.threadId)) {
        throw new HostCommandError('unknown_thread', 'thread is not running on this host');
      }
      if (runtime.resizeWork) {
        await runtime.resizeWork({
          threadId: command.threadId,
          cols: command.cols,
          rows: command.rows
        });
      }
      return { threadId: command.threadId, resized: true as const };
    }
    case 'thread.input': {
      runtime.executionLeases?.guard(command.threadId);
      if (!runtime.threads.has(command.threadId)) {
        throw new HostCommandError('unknown_thread', 'thread is not running on this host');
      }
      if (runtime.writeWork) {
        await runtime.writeWork({ threadId: command.threadId, data: command.data });
      }
      return { threadId: command.threadId, accepted: true as const };
    }
    case 'thread.stop': {
      const release = runtime.executionLeases?.stop(command.threadId);
      if (release) await release;
      else if (runtime.stopWork) {
        await runtime.stopWork({ threadId: command.threadId });
      }
      runtime.threads.delete(command.threadId);
      return { threadId: command.threadId, stopped: true as const };
    }
    case 'thread.plan.cancel': {
      if (!runtime.threads.has(command.threadId)) return { threadId: command.threadId, cancelled: false };
      const cancelled = await runtime.cancelPlan?.({ threadId: command.threadId, expectedTurnId: command.expectedTurnId }) ?? false;
      // stopThread releases its provider session. The next turn must resume it.
      if (cancelled) runtime.threads.delete(command.threadId);
      return { threadId: command.threadId, cancelled };
    }
    case 'thread.background.stop': {
      if (!runtime.threads.has(command.threadId)) return { threadId: command.threadId, stopped: false };
      const stopped = await runtime.stopBackgroundTask?.({ threadId: command.threadId, itemId: command.itemId }) ?? false;
      return { threadId: command.threadId, stopped };
    }
    case 'thread.lease.renew': {
      if (!runtime.executionLeases) throw new HostCommandError('execution_lease_invalid', 'No active execution lease');
      return runtime.executionLeases.renew(command);
    }
    case 'thread.retain': {
      // Advisory and self-expiring: unknown threads are accepted so a hold set
      // before a lazy resume still applies once the session is hosted again.
      await runtime.retainThread?.({ threadId: command.threadId, retainUntilMs: command.retainUntilMs });
      return { threadId: command.threadId, retainUntilMs: command.retainUntilMs };
    }
    case 'thread.resume':
      runtime.executionLeases?.guard(command.threadId, command.environmentId);
      return applyThreadResume(runtime, command);
    case 'thread.rewind.prepare': {
      const environment = requireEnvironment(runtime, command.environmentId);
      if (!runtime.prepareRewind) {
        throw new HostCommandError('unsupported', 'thread rewind is not available on this host');
      }
      const cwd = confineThreadCwd(environment.path, command.cwd);
      const prepared = await runtime.prepareRewind({
        threadId: command.threadId,
        environmentId: command.environmentId,
        leaseId: command.leaseId,
        projectId: command.projectId,
        providerId: command.providerId,
        sourceProviderThreadId: command.sourceProviderThreadId,
        retainThroughProviderCheckpoint: command.retainThroughProviderCheckpoint,
        cwd,
        bridgeLaunch: command.bridgeLaunch,
        permissionMode: command.permissionMode,
        model: command.model,
        reasoningLevel: command.reasoningLevel,
        automatedSkillIds: command.automatedSkillIds
      });
      return {
        threadId: command.threadId,
        prepared: true as const,
        providerThreadId: prepared.providerThreadId
      };
    }
    case 'thread.rewind.discard': {
      if (runtime.discardRewind) {
        await runtime.discardRewind({
          leaseId: command.leaseId,
          environmentId: command.environmentId
        });
      }
      return { leaseId: command.leaseId, discarded: true as const };
    }
    case 'thread.rename': {
      requireThread(runtime, command.threadId);
      if (runtime.renameWork) {
        await runtime.renameWork({ threadId: command.threadId, title: command.title });
      }
      return { threadId: command.threadId, renamed: true as const };
    }
    case 'thread.archive': {
      const environment = requireEnvironment(runtime, command.environmentId);
      if (!runtime.archiveWork) {
        throw new HostCommandError('unsupported', 'thread archive is not available on this host');
      }
      const cwd = confineThreadCwd(environment.path, command.cwd);
      await runtime.archiveWork({
        threadId: command.threadId,
        environmentId: command.environmentId,
        providerId: command.providerId,
        providerThreadId: command.providerThreadId,
        cwd,
        bridgeLaunch: command.bridgeLaunch
      });
      return { threadId: command.threadId, archived: true as const };
    }
    case 'thread.unarchive': {
      const environment = requireEnvironment(runtime, command.environmentId);
      if (!runtime.unarchiveWork) {
        throw new HostCommandError('unsupported', 'thread unarchive is not available on this host');
      }
      const cwd = confineThreadCwd(environment.path, command.cwd);
      await runtime.unarchiveWork({
        threadId: command.threadId,
        environmentId: command.environmentId,
        providerId: command.providerId,
        providerThreadId: command.providerThreadId,
        cwd,
        bridgeLaunch: command.bridgeLaunch
      });
      return { threadId: command.threadId, unarchived: true as const };
    }
    case 'thread.goal.clear': {
      requireThread(runtime, command.threadId);
      if (!runtime.clearGoal) {
        throw new HostCommandError('unsupported', 'thread goal clear is not available on this host');
      }
      const result = await runtime.clearGoal({ threadId: command.threadId });
      return { threadId: command.threadId, cleared: result.cleared };
    }
    case 'thread.settings.update': {
      requireThread(runtime, command.threadId);
      if (!runtime.updateThreadSettings) {
        // No handler means no bridge path: unsupported, never a success.
        return { status: 'unsupported' as const, reason: 'thread settings are not available on this host' };
      }
      return runtime.updateThreadSettings({
        threadId: command.threadId,
        revision: command.revision,
        ...(command.fromMode !== undefined ? { fromMode: command.fromMode } : {}),
        options: command.options
      });
    }
    case 'turn.submit': {
      runtime.executionLeases?.guard(command.threadId, command.environmentId);
      if (command.mode === 'steer-strict') {
        if (!command.expectedTurnId || !command.clientRequestId || command.resume || !runtime.submitTurn
          || runtime.threads.get(command.threadId)?.environmentId !== command.environmentId) {
          throw new HostCommandError('stale_turn', 'Strict steering requires a live thread and expected turn');
        }
      } else {
        await resumeThreadRuntimeIfMissing(runtime, command);
      }
      if (runtime.submitTurn) {
        await runtime.submitTurn({
          threadId: command.threadId,
          input: command.input,
          mode: command.mode,
          model: command.model,
          reasoningLevel: command.reasoningLevel,
      serviceTier: command.serviceTier,
          acpMode: command.acpMode,
          claudeCodePermissionMode: command.claudeCodePermissionMode,
          providerOptions: command.providerOptions,
          clientRequestId: command.clientRequestId,
          permissionMode: command.resume?.permissionMode,
          permissionEscalation: command.permissionEscalation,
          expectedTurnId: command.expectedTurnId
        });
      } else {
        runtime.emit({ threadId: command.threadId, kind: 'turn.completed' });
      }
      return { threadId: command.threadId, accepted: true as const };
    }
    case 'plugin.host.call':
    case 'plugin.host.cancel':
    case 'plugin.host.dispose': {
      if (!runtime.pluginHosts) throw new HostCommandError('unsupported', 'Plugin host workers are unavailable');
      if (command.type === 'plugin.host.call') return runtime.pluginHosts.call(command);
      if (command.type === 'plugin.host.cancel') return runtime.pluginHosts.cancel(command);
      return runtime.pluginHosts.dispose(command);
    }
    case 'peer.forward': {
      if (!runtime.peerForwarder) throw new HostCommandError('peer_app_unavailable', 'trusted local peer app is unavailable');
      return runtime.peerForwarder.forward(command);
    }
    case 'terminal.start_cli': {
      const cwd = confineThreadCwd(command.root, command.cwd);
      runtime.executionLeases?.guardPath(cwd);
      if (!runtime.startCliTerminal) throw new HostCommandError('unsupported', 'CLI Agents are unavailable on this host');
      const { sessionId } = command.grant;
      runtime.executionLeases?.guardSessionId(sessionId);
      if (runtime.terminals.has(sessionId)) throw new HostCommandError('terminal_exists', 'Terminal is already running');
      if (runtime.terminals.size >= 128) throw new HostCommandError('terminal_limit', 'Close a running terminal before starting another');
      runtime.terminals.set(sessionId, { cwd });
      try {
        const started = await runtime.startCliTerminal({ ...command, cwd });
        return { sessionId, started: true as const, ...started };
      } catch (error) {
        runtime.terminals.delete(sessionId);
        throw error;
      }
    }
    case 'terminal.start': {
      const cwd = confineThreadCwd(command.root, command.cwd);
      runtime.executionLeases?.guardSessionId(command.sessionId);
      if (!command.leaseOwner) runtime.executionLeases?.guardPath(cwd);
      if (!runtime.startTerminal) throw new HostCommandError('unsupported', 'Terminals are unavailable on this host');
      if (runtime.terminals.has(command.sessionId)) throw new HostCommandError('terminal_exists', 'Terminal is already running');
      if (runtime.terminals.size >= 128) throw new HostCommandError('terminal_limit', 'Close a running terminal before starting another');
      if (command.leaseOwner && (!runtime.executionLeases || command.command)) throw new HostCommandError('execution_lease_invalid', 'Invalid leased terminal');
      const checkLease = command.leaseOwner && runtime.executionLeases!.attach(command.leaseOwner, command.sessionId, cwd);
      // Reserve before spawn: a fast process can exit before its start RPC resolves.
      runtime.terminals.set(command.sessionId, { cwd });
      try {
        const started = await runtime.startTerminal({
          sessionId: command.sessionId, cwd, cols: command.cols ?? 80,
          rows: command.rows ?? 24, command: command.command
        });
        if (checkLease) {
          try { checkLease(); } catch (error) {
            await runtime.stopTerminal!({ sessionId: command.sessionId });
            throw error;
          }
        }
        return { sessionId: command.sessionId, started: true as const,
          ...(started?.pid !== undefined ? { pid: started.pid } : {}) };
      } catch (error) {
        runtime.terminals.delete(command.sessionId);
        throw error;
      }
    }
    case 'terminal.input': {
      if (command.leaseOwner && !runtime.executionLeases) throw new HostCommandError('execution_lease_invalid', 'No active execution lease');
      runtime.executionLeases?.guardTerminal(command.sessionId, command.data, command.leaseOwner);
      requireTerminal(runtime, command.sessionId);
      if (runtime.writeTerminal) {
        await runtime.writeTerminal({ sessionId: command.sessionId, data: command.data });
      }
      return { sessionId: command.sessionId, accepted: true as const };
    }
    case 'terminal.resize': {
      requireTerminal(runtime, command.sessionId);
      if (runtime.resizeTerminal) {
        await runtime.resizeTerminal({
          sessionId: command.sessionId,
          cols: command.cols,
          rows: command.rows
        });
      }
      return { sessionId: command.sessionId, resized: true as const };
    }
    case 'terminal.stop': {
      // A natural exit may race the owner's close. Closing remains idempotent.
      if (runtime.stopTerminal) {
        await runtime.stopTerminal({ sessionId: command.sessionId });
      }
      runtime.terminals.delete(command.sessionId);
      return { sessionId: command.sessionId, stopped: true as const };
    }
    case 'host.list_commands':
      return listHostCommands(command);
    case 'host.mcp_catalogue':
      return buildMcpCatalogueWithNotes();
    case 'host.list_files':
      return { files: (await Promise.all(command.roots.map(listRoot))).flat() };
    case 'host.list_dir': {
      const boundary = command.boundaryPath === undefined ? null : await resolveHostFsRoot(command.root, command.boundaryPath);
      const contained = await resolveListDirTarget(command.root, command.relPath);
      if (!contained) {
        throw new HostCommandError('path_not_found', 'path is outside the authorized root');
      }
      if (boundary && !isWithin(contained, boundary)) throw new HostCommandError('invalid_path', 'Directory escapes nested boundary');
      let stat;
      try {
        stat = await asyncStat(contained);
      } catch {
        throw new HostCommandError('path_not_found', 'directory not found');
      }
      if (!stat.isDirectory()) {
        throw new HostCommandError('path_not_found', 'not a directory');
      }
      return { entries: await listDirShallow(contained) };
    }
    case 'host.read_file': {
      if (command.byteRange) {
        try {
          const { offset, length, requireCanonicalRoot } = command.byteRange;
          return await readConfinedFileRange(command.root, command.relPath, offset, length,
            requireCanonicalRoot ? { expectedRoot: command.root } : undefined);
        } catch (error) {
          mapWorkspaceError(error);
        }
      }
      const contained = await resolveContainedReal(command.root, command.relPath);
      if (!contained) {
        throw new HostCommandError('path_not_found', 'path is outside the authorized root');
      }
      let stat;
      try {
        stat = await asyncStat(contained);
      } catch {
        throw new HostCommandError('path_not_found', 'file not found');
      }
      if (!stat.isFile()) throw new HostCommandError('path_not_found', 'not a file');
      const image = isImageRelPath(command.relPath);
      const cap = image ? MAX_IMAGE_READ_BYTES : MAX_READ_BYTES;
      if (stat.size > cap) {
        throw new HostCommandError('too_large', 'file exceeds the read cap');
      }
      // PDF streams contain binary data; UTF-8 decoding corrupts their bytes.
      const binary = image || command.relPath.toLowerCase().endsWith('.pdf');
      let file: Awaited<ReturnType<typeof open>> | undefined;
      try {
        file = await open(contained, 'r');
        const current = await file.stat();
        if (!current.isFile() || current.size > cap) throw new HostCommandError('too_large', 'file exceeds the read cap');
        const buffer = Buffer.alloc(current.size);
        let size = 0;
        while (size < buffer.length) {
          const chunk = await file.read(buffer, size, buffer.length - size, size);
          if (!chunk.bytesRead) break;
          size += chunk.bytesRead;
        }
        const body = buffer.subarray(0, size);
        return { content: body.toString(binary ? 'base64' : 'utf8'), encoding: binary ? 'base64' as const : 'utf8' as const };
      } finally { await file?.close().catch(() => {}); }
    }
    case 'host.write_file':
      return writeHostFile(command);
    case 'host.mkdir':
      return mkdirHostPath(command);
    case 'host.move_path':
      return moveHostPath(command);
    case 'host.snapshot_path':
      return snapshotHostPath(command);
    case 'host.remove_path':
      return removeHostPath(command);
    case 'host.browse_directory':
      return browseHostDirectory(command);
    case 'host.paths_exist':
      return checkHostPathsExist(command);
    case 'host.inspect_directories':
      return inspectDirectories(command.paths, command.checkoutIdentity);
    case 'host.list_paths':
      return listHostPaths(command);
    case 'host.read_path':
      return readHostPath(command);
    case 'host.file_metadata':
      return readHostFileMetadata(command);
    case 'host.pick_folder':
      return pickHostFolder();
    case 'host.git_file':
      return command.operation === 'head' ? readCheckoutHead(command.root, command.path) : discardCheckoutFile(command.root, command.path, command.expectedSha256);
    case 'host.git_history':
      return readCheckoutHistory(command.root, command.limit);
    case 'host.list_branches':
      try {
        return await workspaceBranches(command.workspacePath, command.limit);
      } catch (error) {
        mapWorkspaceError(error);
      }
    case 'workspace.status':
      try {
        return await workspaceStatus(command.workspacePath);
      } catch (error) {
        mapWorkspaceError(error);
      }
    case 'workspace.diff':
      try {
        return await workspaceDiff(command.workspacePath, command.target);
      } catch (error) {
        mapWorkspaceError(error);
      }
    case 'workspace.diffFiles':
      try {
        return await workspaceDiffFiles(command.workspacePath, command.target, command.maxFiles ?? 400);
      } catch (error) {
        mapWorkspaceError(error);
      }
    case 'workspace.diffPatch':
      try {
        return await workspaceDiffPatch(
          command.workspacePath,
          command.target,
          command.paths,
          command.maxBytesPerFile ?? 64 * 1024
        );
      } catch (error) {
        mapWorkspaceError(error);
      }
    case 'workspace.commit':
      try {
        return await workspaceCommit(command.workspacePath, command.message, command.noVerify);
      } catch (error) {
        mapWorkspaceError(error);
      }
    case 'workspace.squash_merge':
      try {
        return await workspaceSquashMerge(command.workspacePath, command.targetBranch, command.message);
      } catch (error) {
        mapWorkspaceError(error);
      }
    case 'workspace.pull_request':
      try {
        return { pullRequest: await workspacePullRequest(command.workspacePath) };
      } catch (error) {
        mapWorkspaceError(error);
      }
    case 'workspace.pull_request_ready':
      try {
        return await workspacePullRequestAction(command.workspacePath, { operation: 'ready' });
      } catch (error) {
        mapWorkspaceError(error);
      }
    case 'workspace.pull_request_draft':
      try {
        return await workspacePullRequestAction(command.workspacePath, { operation: 'draft' });
      } catch (error) {
        mapWorkspaceError(error);
      }
    case 'workspace.pull_request_merge':
      try {
        return await workspacePullRequestAction(command.workspacePath, { operation: 'merge', method: command.method });
      } catch (error) {
        mapWorkspaceError(error);
      }
    case 'workspace.pull_request_create':
      try {
        return {
          pullRequest: await workspacePullRequestCreate(command.workspacePath, {
            title: command.title,
            body: command.body,
            base: command.base,
            draft: command.draft
          })
        };
      } catch (error) {
        mapWorkspaceError(error);
      }
    case 'workspace.processes.list': {
      if (process.platform === 'win32') {
        return { processes: [], truncated: false, supported: false as const };
      }
      const listed = await listProcessesWithCwdUnder({ directory: command.workspacePath });
      listed.sort((left, right) => left.pid - right.pid);
      const truncated = listed.length > WORKSPACE_PROCESS_LIST_CAP;
      return {
        processes: listed.slice(0, WORKSPACE_PROCESS_LIST_CAP),
        truncated,
        supported: true as const
      };
    }
    case 'workspace.processes.kill': {
      const killed = await killProcessesWithCwdUnder({
        directory: command.workspacePath,
        pids: command.pids
      });
      return { killed };
    }
    case 'project.catalogue.list':
      return (runtime.projectCatalogue ??= new ProjectCatalogue(runtime.dataDir, undefined)).page(command.offset, command.limit);
    case 'project.catalogue.register':
      return { projects: await (runtime.projectCatalogue ??= new ProjectCatalogue(runtime.dataDir, undefined)).register(command.projects) };
    case 'project.clone_default_path':
      return { path: await resolveCloneDefaultPath(runtime.dataDir, command.projectSlug) };
    case 'project.clone':
      try {
        const cloned = await cloneProject({
          dataDir: runtime.dataDir,
          projectSlug: command.projectSlug,
          remoteUrl: command.remoteUrl,
          targetPath: command.targetPath,
          onProgress: (text) => {
            runtime.emit({ kind: 'project.clone.progress', payload: { text } });
          }
        });
        await (runtime.projectCatalogue ??= new ProjectCatalogue(runtime.dataDir, undefined)).register([{ path: cloned.path }]);
        return cloned;
      } catch (error) {
        mapWorkspaceError(error);
      }
    case 'codex.inference.complete':
      return completeCodexInference(command);
    case 'codex.voice.transcribe':
      return transcribeCodexVoice(command);
    case 'codex.voice.status':
      return probeCodexVoiceStatus();
    case 'interactive.resolve': {
      try {
        if (!runtime.deliverInteractiveResolve) {
          throw new HostCommandError(
            'interactive_request_resolution_unavailable',
            'Interactive request resolution is not available on this host'
          );
        }
        runtime.deliverInteractiveResolve({
          threadId: command.threadId,
          interactionId: command.interactionId,
          providerId: command.providerId,
          providerThreadId: command.providerThreadId,
          providerRequestId: command.providerRequestId,
          resolution: command.resolution
        });
      } catch (error) {
        if (error instanceof HostCommandError) throw error;
        throw new HostCommandError(
          error instanceof Error && 'code' in error && typeof error.code === 'string'
            ? error.code
            : 'stale_interactive_request',
          error instanceof Error ? error.message : String(error)
        );
      }
      return { interactionId: command.interactionId, delivered: true as const };
    }
    case 'provider.cli_status':
      return getProviderCliStatus();
    case 'provider.cli_install':
      return runProviderCliInstall({
        provider: command.provider,
        actionKind: command.actionKind
      });
    case 'host.global_skills_status':
      return readGlobalSkillsStatus({ names: command.names, homeDir: runtime.homeDir });
    case 'host.install_global_skills':
      return installGlobalSkills({ skills: command.skills, homeDir: runtime.homeDir });
    case 'peer_daemon.status':
      return peerDaemonStatus(runtime.peerSsh, command.remote, command.serverHost);
    case 'peer_daemon.restart':
      return peerDaemonRestart(runtime.peerSsh, command.remote, command.serverHost);
    case 'peer_daemon.logs':
      return peerDaemonLogs(runtime.peerSsh, command.remote, command.serverHost);
    case 'peer_tunnel.open': {
      const ssh = runtime.peerSsh;
      if (!ssh.tunnel) throw new HostCommandError('unsupported', 'SSH tunnels are unavailable on this host');
      await ssh.tunnel(command.remote, command.localPort, command.remotePort);
      return { ok: true as const };
    }
    case 'peer_tunnel.close': {
      const ssh = runtime.peerSsh;
      return { ok: true as const, closed: ssh.untunnelAll?.(command.remote) ?? false };
    }
    case 'peer_daemon.install': {
      if ('connect' in command) {
        return peerDaemonConnectInstall(runtime.peerSsh, command);
      }
      let serverHost: string;
      try {
        serverHost = new URL(command.serverUrl).hostname;
      } catch {
        throw new HostCommandError('invalid_server_url', 'server URL is invalid');
      }
      return peerDaemonInstall(runtime.peerSsh, {
        remote: command.remote,
        joinCode: command.joinCode,
        hostId: command.hostId,
        serverUrl: command.serverUrl,
        serverHost: command.sshTunnel ? `ssh-${command.hostId}` : serverHost,
        sshTunnel: command.sshTunnel,
        ...(command.replaceEnrollment ? { replaceEnrollment: true } : {}),
        artifactPath: command.artifactPath
      });
    }
    case 'host.environment.settings':
      if (!runtime.savedEnvironment) throw new HostCommandError('unsupported', 'Environment settings are unavailable on this machine');
      return runtime.savedEnvironment.status();
    case 'host.environment.save':
      if (!runtime.savedEnvironment) throw new HostCommandError('unsupported', 'Environment settings are unavailable on this machine');
      return runtime.savedEnvironment.save({ name: command.name, value: command.value, expectedRevision: command.expectedRevision });
    case 'host.environment.replace':
      if (!runtime.machineEnvironment) throw new HostCommandError('unsupported', 'Machine environment is unavailable');
      return runtime.savedEnvironment
        ? runtime.savedEnvironment.withHigherPriorityEnvironment(() => runtime.machineEnvironment!.replace(command.entries))
        : runtime.machineEnvironment.replace(command.entries);
    case 'preview.replace':
      if (!runtime.previewTunnel) throw new HostCommandError('unsupported', 'Preview sharing is unavailable on this machine');
      return runtime.previewTunnel.replace(command);
    case 'desktop.browser.list_instances':
    case 'desktop.browser.list_tabs':
    case 'desktop.browser.create_tab':
    case 'desktop.browser.reveal_tab':
    case 'desktop.browser.close_tab':
    case 'desktop.browser.capture_tab':
    case 'desktop.browser.acquire_control':
    case 'desktop.browser.open_connection':
    case 'desktop.browser.release_control':
    case 'desktop.browser.list_import_sources':
    case 'desktop.browser.import_cookies':
      return requestDesktopBrowser(runtime, command);
    case 'peer.control':
      throw new HostCommandError('capability_denied', 'peer control requires authenticated enrollment connection');
    default: {
      const exhaustive: never = command;
      throw new HostCommandError('unknown_command', `unsupported command ${(exhaustive as { type: string }).type}`);
    }
  }
}
